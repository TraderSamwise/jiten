/**
 * Three devices and one cloud in random order: edits, deletions, a cleared history, syncs that are
 * cut off or not answered, two tabs of a browser, and a cloud that is lost or comes back as an
 * older copy. In the end all have to hold the same, and nothing may be missing.
 *
 *   yarn simulate:sync                        one minute of runs
 *   yarn simulate:sync --seed 381 --runs 1    one run again
 *   yarn simulate:sync --no-loss              the cloud is never lost, and no device may think so
 *   yarn simulate:sync --beside 85218e50      every second run has that build as the third device
 *
 * What an older build cannot do is only reported: see "A cloud that was lost" in
 * docs/ARCHITECTURE.md. It takes any commit from the last update of Build 25 (c34c5680) on.
 */
import type { Client } from "@libsql/client/web";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import type { WrappedUserDb } from "../db/user-db";
import { connect, createSyncServer } from "../test/sync-server";

const ROOT = path.resolve(__dirname, "..");
const STEPS = 40;
const arg = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? undefined : (process.argv[at + 1] ?? "");
};
const { log: say } = console;

/** What the engine asks of a phone or a browser, and of the sign-in service. */
const STAND_IN = `
  const kept = new Map();
  const nothing = () => ({});
  const storage = {
    getItem: async (key) => kept.get(key) ?? null,
    setItem: async (key, value) => void kept.set(key, value),
    removeItem: async (key) => void kept.delete(key),
  };
  const known = {
    __esModule: true,
    default: storage,
    Platform: { OS: "web", select: (of) => of.web ?? of.default },
    captureException() {},
    clerkInstance: () => "here",
  };
  module.exports = new Proxy(known, { get: (of, key) => (key in of ? of[key] : nothing), has: () => true });`;
const STANDS_IN =
  /^(react-native|expo-[\w-]+|@react-native-async-storage\/async-storage|@\/lib\/(sentry|clerk-instance))$/;

interface Engine {
  createTestDb: () => WrappedUserDb & { close: () => void };
  setDataOwner?: (db: WrappedUserDb, userId: string) => Promise<void>;
  deleteSelectedData: (db: WrappedUserDb, turso: null, what: Set<string>) => Promise<void>;
  sync: (db: WrappedUserDb, turso: Client, options?: object) => Promise<{ ok: boolean }>;
}

/** The sync of the source in `root`, as a maker of engines: each device keeps its own in memory. */
async function loadEngine(root: string): Promise<() => Engine> {
  const has = (file: string, text = "") =>
    fs.existsSync(path.join(root, file)) &&
    fs.readFileSync(path.join(root, file), "utf8").includes(text);
  const contents = [
    'export { sync } from "@/db/sync-engine";',
    'export { deleteSelectedData } from "@/db/sync-helpers";',
    'export { createTestDb } from "@/test/test-db";',
    has("db/data-owner.ts", "setDataOwner")
      ? 'export { setDataOwner } from "@/db/data-owner";'
      : "",
  ].join("\n");
  const packages = path.join(root, "packages");
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: root, loader: "ts" },
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    logLevel: "error",
    nodePaths: [path.join(ROOT, "node_modules")],
    resolveExtensions: [".web.tsx", ".web.ts", ".tsx", ".ts", ".js", ".json"],
    external: ["better-sqlite3", "@libsql/client"],
    alias: {
      "@tradersamwise/jiten-reader-core": path.join(packages, "japanese-reader-core/src/index.ts"),
      "@tradersamwise/jiten-reader-react-native": path.join(
        packages,
        "japanese-reader/src/index.ts",
      ),
      "@": root,
    },
    define: { __DEV__: "false" },
    plugins: [
      {
        name: "stand-ins",
        setup(bundle) {
          bundle.onResolve({ filter: STANDS_IN }, () => ({ path: "x", namespace: "stand-in" }));
          bundle.onLoad({ filter: /./, namespace: "stand-in" }, () => ({ contents: STAND_IN }));
        },
      },
    ],
  });
  const run = new Function("module", "exports", "require", outputFiles[0].text);
  // Before that the options were three functions.
  const takesOptions = has("db/sync-engine.ts", "SyncOptions");
  return () => {
    const module = { exports: {} as Engine };
    run(module, module.exports, createRequire(path.join(ROOT, "package.json")));
    const engine = module.exports;
    return takesOptions ? engine : { ...engine, sync: (db, turso) => engine.sync(db, turso) };
  };
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

/** The time of all devices and the cloud. */
let now = 0;
const RealDate = Date;
class TestDate extends RealDate {
  constructor(...args: unknown[]) {
    super(...((args.length > 0 ? args : [now]) as [number]));
  }
  static now = () => now;
}

/** Whether a device took the cloud for lost. */
let alarms = 0;
function listen() {
  for (const level of ["log", "error"] as const) console[level] = () => {};
  console.warn = (message: unknown) => void (/cloud was lost/.test(String(message)) && alarms++);
}

/** A request that arrives late can bring back a session that no device fetches any more. */
const IS_SHOWN = `started_at > COALESCE(
  (SELECT value FROM sync_meta WHERE key = 'sessions_cleared_until'), '')`;
const CONTENTS = {
  notes: "SELECT literal, mnemonic, updated_at, deleted_at FROM user_kanji_notes ORDER BY 1",
  sessions: `SELECT id FROM practice_sessions WHERE ${IS_SHOWN} ORDER BY 1`,
  books: `SELECT id, raw_content, updated_at, deleted_at FROM books WHERE is_default = 0 ORDER BY 1`,
};
const count = { lost: 0, copies: 0, failed: 0 };

/** Returns what is wrong in the end, or nothing. */
async function runOnce(seed: number, engines: (() => Engine)[], mayLose: boolean) {
  let state = seed;
  const random = (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
  now = RealDate.UTC(2027, 0, 1);
  const clock = () => now;
  let cloud = createSyncServer(clock);
  let copy: Buffer | undefined;
  const late: (() => void)[] = [];
  const devices: { db: ReturnType<Engine["createTestDb"]>; engine: Engine }[] = [];
  for (const load of engines) {
    const engine = load();
    const db = engine.createTestDb();
    await engine.setDataOwner?.(db, "me");
    devices.push({ db, engine });
  }
  const tab = { db: devices[0].db, engine: engines[0]() };

  const sync = async ({ db, engine }: (typeof devices)[number], isCalm = false) => {
    const cutAt = isCalm || random(4) ? 0 : 1 + random(14);
    let asked = 0;
    const turso = connect(
      cloud,
      () => ++asked === cutAt,
      (arrive) => {
        if (isCalm || random(25)) return false;
        if (random(2)) arrive();
        else late.push(arrive);
        return true;
      },
    );
    now += 1000;
    const { ok } = await engine.sync(db, turso, { userId: "me", background: !random(3) });
    if (!ok) count.failed++;
    return ok;
  };

  const notes = new Map<string, { mnemonic?: string; deleted_at: string | null }>();
  const sessions = new Map<string, string>();
  const books = new Set<string>();
  let clearedAt = "";
  for (let step = 0; step < STEPS; step++) {
    const device = devices[random(devices.length)];
    const { db } = device;
    now += 1000 + random(2000);
    const at = new TestDate().toISOString();
    if (late.length > 0 && random(2)) late.shift()!();
    const action = random(22);
    if (action < 6) {
      const [literal, mnemonic] = [`k${random(8)}`, `v${step}`];
      await db.runAsync(
        `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(literal) DO UPDATE SET mnemonic = excluded.mnemonic,
           updated_at = excluded.updated_at, deleted_at = NULL`,
        [literal, mnemonic, at],
      );
      notes.set(literal, { mnemonic, deleted_at: null });
    } else if (action === 6) {
      const literal = `k${random(8)}`;
      const { changes } = await db.runAsync(
        "UPDATE user_kanji_notes SET deleted_at = ?, updated_at = ? WHERE literal = ?",
        [at, at, literal],
      );
      if (changes > 0) notes.set(literal, { deleted_at: at });
    } else if (action < 9) {
      await db.runAsync(
        `INSERT INTO practice_sessions
           (id, session_id, practice_mode, started_at, duration_ms, total_items, correct_count)
         VALUES (?, ?, 'flashcard', ?, 0, 1, 1)`,
        [`s${step}`, `s${step}`, at],
      );
      sessions.set(`s${step}`, at);
    } else if (action === 9) {
      await db.runAsync(
        `INSERT INTO books (id, title, saved, raw_content, created_at, updated_at)
         VALUES (?, 'A book', 1, 'its text', ?, ?)`,
        [`b${step}`, at, at],
      );
      books.add(`b${step}`);
    } else if (action === 10 && random(2)) {
      await device.engine.deleteSelectedData(db, null, new Set(["practice"]));
      clearedAt = at;
    } else if (action === 11) copy = cloud.serialize();
    else if (action === 12 && mayLose) {
      cloud = createSyncServer(clock);
      count.lost++;
    } else if (action === 13 && mayLose && copy) {
      cloud = createSyncServer(clock, copy);
      count.copies++;
    } else if (action === 14) await Promise.all([sync(devices[0]), sync(tab)]);
    else if (action === 15) await Promise.all([sync(devices[0]), sync(devices[1])]);
    else await sync(device);
  }
  for (const arrive of late) arrive();
  const problems: string[] = [];
  const rounds = 4;
  for (let round = 1; round <= rounds; round++)
    for (const [i, device] of devices.entries()) {
      // Longer than a compare in the background waits for the next one.
      now += 11 * 60_000;
      const before = alarms;
      const isOk = await sync(device, true);
      // In the first round an older build can meet a cloud that only the others set up.
      if (round > 1 && !isOk) problems.push(`device ${i + 1} still fails in round ${round}`);
      if (round === rounds && alarms > before)
        problems.push(`device ${i + 1} still takes the cloud for lost`);
    }

  const held: Record<string, Record<string, unknown>[]>[] = [];
  for (const { db } of devices)
    held.push({
      notes: await db.getAllAsync(CONTENTS.notes),
      sessions: await db.getAllAsync(CONTENTS.sessions),
      books: await db.getAllAsync(CONTENTS.books),
    });
  const there = Object.fromEntries(
    Object.entries(CONTENTS).map(([name, sql]) => [name, cloud.prepare(sql).all()]),
  ) as (typeof held)[number];
  for (const { db } of devices) db.close();
  cloud.close();

  for (const [i, each] of held.entries())
    for (const name of Object.keys(CONTENTS))
      if (JSON.stringify(each[name]) !== JSON.stringify(there[name]))
        problems.push(`device ${i + 1} has other ${name} than the cloud`);
  for (const [literal, { mnemonic, deleted_at }] of notes) {
    const row = there.notes.find((note) => note.literal === literal);
    const isRight =
      row?.deleted_at === deleted_at && (deleted_at !== null || row.mnemonic === mnemonic);
    if (!isRight) problems.push(`note ${literal} is not the newest`);
  }
  for (const [id, at] of sessions) {
    const isThere = there.sessions.some((session) => session.id === id);
    if (isThere !== at > clearedAt)
      problems.push(`session ${id} ${isThere ? "came back" : "is missing"}`);
  }
  for (const id of books)
    if (there.books.find((book) => book.id === id)?.raw_content !== "its text")
      problems.push(`book ${id} is not whole`);
  return problems;
}

// ---------------------------------------------------------------------------

async function main() {
  const beside = arg("beside");
  const mayLose = arg("no-loss") === undefined;
  const first = Number(arg("seed") ?? 1);
  const runs = Number(arg("runs") ?? Infinity);
  const until = performance.now() + Number(arg("seconds") ?? 60) * 1000;

  const thisBuild = await loadEngine(ROOT);
  let other: (() => Engine) | undefined;
  if (beside) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "jiten-beside-"));
    try {
      const files = execFileSync(
        "git",
        ["archive", beside, "db", "lib", "packages", "stores", "test"],
        {
          cwd: ROOT,
          maxBuffer: 1024 ** 3,
        },
      );
      execFileSync("tar", ["x", "-C", folder], { input: files });
      other = await loadEngine(folder);
    } finally {
      fs.rmSync(folder, { recursive: true });
    }
  }

  listen();
  globalThis.Date = TestDate as DateConstructor;
  const results = { "this build alone": [0, 0], [`beside ${beside}`]: [0, 0] };
  for (let seed = first; seed < first + runs && performance.now() < until; seed++) {
    const isBeside = !!other && seed % 2 === 1;
    const third = isBeside ? other! : thisBuild;
    const before = alarms;
    const problems = await runOnce(seed, [thisBuild, thisBuild, third], mayLose);
    if (!mayLose && alarms > before) problems.push("the cloud was taken for lost");
    const result = results[isBeside ? `beside ${beside}` : "this build alone"];
    result[0]++;
    if (problems.length === 0) continue;
    if (++result[1] <= 10)
      say(`seed ${seed}${isBeside ? ` beside ${beside}` : ""}: ${problems.join("; ")}`);
  }
  for (const [name, [all, bad]] of Object.entries(results))
    if (all > 0) say(`${name}: ${all} runs, ${bad} with something wrong`);
  say(`${count.lost} clouds lost, ${count.copies} older copies, ${count.failed} syncs that failed`);
  if (results["this build alone"][1] > 0) process.exitCode = 1;
}

void main();
