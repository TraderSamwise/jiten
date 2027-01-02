/**
 * The seeds of the long random runs before an update, as a second opinion beside `simulate-sync.ts`:
 * other edits for the same seed, through the app's own library for the cloud, and `--twin`.
 *
 *   yarn tsx scripts/simulate-two-phones.ts --mode new --twin 2 --seed 144 --runs 1 --steps 27 --lost-one-in 8
 *
 *   --source <commit>    the sync to test, else that of this folder
 *   --beside <commit>    the build on the third device, for the modes beside, comes and again
 *   --mode               new: all on the sync to test; beside: the third device stays on the other build;
 *                        comes: it gets the update; again: it gets it, loses it and gets it again
 *   --twin 2 or 3        that device was set up from the backup of the first, so both count in one mark
 *   --no-loss            the cloud is never lost; --trace 1 tells what happened
 */
import type { Client } from "@libsql/client/web";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import type { WrappedUserDb } from "../db/user-db";
import { createClient } from "@libsql/client/web";
import { answerOverHttp, createSyncServer } from "../test/sync-server";

type Cloud = ReturnType<typeof createSyncServer>;
/** Through the app's own library and its protocol. */
const connect = (
  cloud: Cloud,
  offline = () => false,
  giveUp = (_arrive: () => void) => false,
): Client =>
  createClient({
    url: "libsql://example.com",
    authToken: "token",
    fetch: async (request: Request) => {
      if (request.method === "GET") return new Response("", { status: 200 });
      const body = await request.text();
      if (offline()) throw new TypeError("Network request failed");
      if (giveUp(() => void answerOverHttp(cloud, body)))
        throw new TypeError("Network request timed out");
      return answerOverHttp(cloud, body);
    },
  } as Parameters<typeof createClient>[0]);

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv;
const arg = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : (process.argv[at + 1] ?? "");
};
const { log: say } = console;
const STEPS = Number(arg("steps") ?? 40);
const isTraced = arg("trace") !== undefined;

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
  /^(react-native|expo-[\w-]+|@react-native-async-storage\/async-storage|@\/lib\/(sentry|clerk-instance)|@\/components\/GlobalErrorHandler)$/;

interface Engine {
  createTestDb: (raw?: any) => WrappedUserDb & { close: () => void };
  createMigratedDb: () => any;
  [name: string]: any;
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
    'export { createTestDb, createMigratedDb } from "@/test/test-db";',
    'export { createJitenReaderBookSource } from "@/app/(tabs)/reader/book-source";',
    'export { makeDefaultListId, seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";',
    'export { answerInPlace, changeList, nextSequentialCards, startOver } from "@/lib/study-place";',
    'export { getUserDrizzle } from "@/db/drizzle";',
    'export { USER_DB_MIGRATIONS } from "@/db/user-migrations";',
    has("db/missing-summaries.ts")
      ? 'export { makeMissingSummaries } from "@/db/missing-summaries";'
      : "",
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
    loader: { ".png": "empty", ".ttf": "empty" },
    jsx: "automatic",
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
  const dropsTexts = has("db/sync-engine.ts", "dropOldTexts");
  return () => {
    const module = { exports: {} as Engine };
    run(module, module.exports, createRequire(path.join(ROOT, "package.json")));
    const engine = module.exports;
    return {
      ...engine,
      dropsTexts,
      ...(takesOptions ? {} : { sync: (db: any, turso: any) => engine.sync(db, turso) }),
    } as any;
  };
}

async function loadCommit(commit: string): Promise<() => Engine> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "jiten-commit-"));
  try {
    const parts = ["app", "components", "db", "lib", "packages", "stores", "test"];
    const options = { cwd: ROOT, maxBuffer: 1024 ** 3 };
    const files = execFileSync("git", ["archive", commit, ...parts], options);
    execFileSync("tar", ["x", "-C", folder], { input: files });
    return await loadEngine(folder);
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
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
  // Of a deleted book each device may still have the text.
  books: `SELECT id, IIF(deleted_at IS NULL, raw_content, NULL) AS raw_content, updated_at, deleted_at FROM books WHERE is_default = 0 ORDER BY 1`,
};

const BOOK = "the-book";
/** As the page does, on both dictionaries of the devices, which have the words the other way round. */
function dictionary(isReversed: boolean) {
  const words = Array.from({ length: 60 }, (_, i) => (isReversed ? 60 - i : i + 1));
  return {
    getAllAsync: async (sql: string, params: any[] = []) =>
      dictionaryDb(words)
        .prepare(sql)
        .all(...params),
    getFirstAsync: async (sql: string, params: any[] = []) =>
      dictionaryDb(words)
        .prepare(sql)
        .get(...params) ?? null,
  };
}
const dictionaries = new Map<number, any>();
function dictionaryDb(words: number[]) {
  if (!dictionaries.has(words[0])) {
    const db = new (require("better-sqlite3"))(":memory:");
    db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, priority INTEGER, jlpt_level INTEGER);
      CREATE TABLE kanji_characters (literal TEXT, frequency_rank INTEGER, jlpt_level INTEGER, grade INTEGER)`);
    words.forEach((id, i) => db.prepare("INSERT INTO entries VALUES (?, ?, 5)").run(id, -i));
    dictionaries.set(words[0], db);
  }
  return dictionaries.get(words[0]);
}
/** Values that were chosen one after the other: none of those that were knowingly replaced may win. */
class Chosen {
  all = new Set<string>();
  replaced = new Set<string>();
  choose(before: unknown, after: unknown) {
    this.replaced.add(String(before));
    this.all.add(String(after));
    this.replaced.delete(String(after));
  }
  isRight = (value: unknown) =>
    this.all.size === 0 || (this.all.has(String(value)) && !this.replaced.has(String(value)));
}

const count = { lost: 0, copies: 0, failed: 0, deleted: 0, back: 0 };

/** Returns what is wrong in the end, or nothing. */
async function runOnce(
  seed: number,
  [thisBuild, other]: (() => Engine)[],
  mode: string,
  mayLose: boolean,
) {
  const dice = (from: number) => {
    let state = from;
    return (below: number) => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % below;
    };
  };
  const random = dice(seed);
  const atSwitch = dice(seed + 1e6);
  let net = random;
  let syncs = 0;
  now = RealDate.UTC(2027, 0, 1);
  const clock = () => now;
  let cloud = createSyncServer(clock);
  let copy: Buffer | undefined;
  const late: (() => void)[] = [];
  const starts =
    mode === "old"
      ? [other, other, other]
      : [thisBuild, thisBuild, mode === "new" ? thisBuild : other];
  const devices: {
    db: ReturnType<Engine["createTestDb"]>;
    engine: Engine;
    raw: any;
    dict: any;
    build: string;
  }[] = [];
  for (const [i, load] of starts.entries()) {
    const engine = load();
    const raw = engine.createMigratedDb();
    const db = engine.createTestDb(raw);
    await engine.setDataOwner?.(db, "me");
    devices.push({
      db,
      engine,
      raw,
      dict: dictionary(i === 1),
      build: load === other ? "old" : "new",
    });
  }
  const tab = { ...devices[0], engine: starts[0]() };
  /** When the third device gets the update, loses it and gets it again. */
  const switches = (mode === "comes" ? [1] : mode === "again" ? [1, 2, 3] : [])
    .map(() => 3 + atSwitch(STEPS - 5))
    .sort((a, b) => a - b);
  const trace = (text: string) => void (isTraced && say("   " + text));
  const show = async () => {
    if (!isTraced) return;
    const line = [];
    for (const { db } of devices) {
      const l = await db.getFirstAsync<any>(
        "SELECT study_position p, new_per_session n, learning_steps s, updated_at u FROM lists WHERE name = 'JLPT N5 Words'",
      );
      const b = await db.getFirstAsync<any>(
        "SELECT font_size f, char_offset c, updated_at u, (SELECT 1 FROM sync_meta WHERE key = 'letter_size:the-book') w FROM books WHERE id = 'the-book'",
      );
      const t = await db.getFirstAsync<any>(
        "SELECT updated_at u FROM built_in_lists WHERE id LIKE '%n5-words%'",
      );
      line.push(
        `[${l?.p} ${l?.n} ${l?.s} ${l?.u?.slice(14, 23)} row ${t?.u?.slice(14, 23)} | ${b?.f}${b?.w ? "*" : ""} ${b?.c} ${b?.u?.slice(14, 23)}]`,
      );
    }
    try {
      const c = cloud
        .prepare(
          "SELECT place p, settings j, updated_at u FROM built_in_lists WHERE id LIKE '%n5-words%'",
        )
        .get() as any;
      const b = cloud
        .prepare("SELECT font_size f, char_offset c, updated_at u FROM books WHERE id = 'the-book'")
        .get() as any;
      const j = c && JSON.parse(c.j);
      line.push(
        `CLOUD [${c?.p} ${j?.new_per_session} ${j?.learning_steps} ${c?.u?.slice(14, 23)} | ${b?.f} ${b?.c} ${b?.u?.slice(14, 23)}]`,
      );
    } catch {}
    trace("      " + line.join(" "));
  };

  const sync = async ({ db, engine }: (typeof devices)[number], isCalm = false) => {
    net = dice(seed * 1000 + syncs++);
    const net1 = net;
    const cutAt = isCalm || net1(4) ? 0 : 1 + net1(14);
    let asked = 0;
    const turso = connect(
      cloud,
      () => ++asked === cutAt,
      (arrive) => {
        if (isCalm || net1(Number(arg("lost-one-in") ?? 25))) return false;
        if (net1(2) || args.includes("--none-late")) arrive();
        else late.push(arrive);
        return true;
      },
    );
    now += 1000;
    // As the app does when it starts.
    if (isCalm || syncs % 3 === 0) await engine.makeMissingSummaries?.(db);
    const { ok } = await engine.sync(db, turso, { userId: "me", background: !net1(3) });
    if (!ok) count.failed++;
    trace(
      `${new TestDate().toISOString().slice(14, 23)} sync ${devices.findIndex((d) => d.db === db) + 1} ${ok ? "ok" : "FAILED"}`,
    );
    return ok;
  };

  const notes = new Map<string, { mnemonic?: string; deleted_at: string | null }>();
  const sessions = new Map<string, string>();
  /** Those with the study days that this build stores. */
  const withDays = new Set<string>();
  let leap = 0;
  const books = new Set<string>();
  /** What came last of each: deleted, or read on by a device that had not heard of that. */
  const fates = new Map<string, { at: string; isDeleted: boolean }>();
  let clearedAt = "";
  const reads: { at: string; offset: number }[] = [];
  const sizes = new Chosen();
  const settings = { new_per_session: new Chosen(), learning_steps: new Chosen() };
  let furthest = 0;
  /** Every word that was studied on any device. All of them count. */
  const studied = new Set<number>();
  const wordsBefore = async (db: WrappedUserDb) =>
    (
      await db.getAllAsync<any>(
        `SELECT entry_id FROM list_entries WHERE list_id = ? AND deleted_at IS NULL
         ORDER BY position, added_at, id LIMIT (SELECT study_position FROM lists WHERE id = ?)`,
        [N5, N5],
      )
    ).map((word) => word.entry_id as number);
  const N5 = devices[0].engine.makeDefaultListId("JLPT N5 Words");
  const firstDate = new TestDate().toISOString();
  await devices[0].db.runAsync(
    `INSERT INTO books (id, title, saved, raw_content, total_chars, created_at, updated_at)
     VALUES (?, 'The book', 1, 'its text', 10000, ?, ?)`,
    [BOOK, firstDate, firstDate],
  );
  books.add(BOOK);
  for (const device of devices) {
    now += 1000;
    await device.engine.seedDefaultListsIfNeeded(device.db, device.dict);
    now += 1000;
    await device.engine.sync(device.db, connect(cloud), { userId: "me" });
  }
  // A phone that was set up from the backup of the first: all that is in it, its mark too.
  const twin = devices[Number(arg("twin") ?? 0) - 1];
  if (twin) {
    now += 1000;
    await devices[0].engine.sync(devices[0].db, connect(cloud), { userId: "me" });
    twin.raw = new (require("better-sqlite3"))(devices[0].raw.serialize());
    twin.db = twin.engine.createTestDb(twin.raw);
    const marks = [devices[0], twin].map(
      ({ raw }) =>
        raw
          .prepare("SELECT value FROM sync_meta WHERE key = 'mark_in_cloud'")
          .pluck()
          .get()
          .split(" ")[0],
    );
    if (!marks[0] || marks[0] !== marks[1]) throw new Error("The twin has no mark, or another one");
  }
  const listOf = (db: WrappedUserDb) =>
    db.getFirstAsync<any>(
      "SELECT study_position AS place, new_per_session, learning_steps FROM lists WHERE id = ?",
      [N5],
    );
  const does = (device: (typeof devices)[number], what: string) =>
    trace(
      `${new TestDate().toISOString().slice(14, 23)} device ${devices.indexOf(device) + 1} (${device.build}) ${what}`,
    );
  /** What came last: a new size, a page read, words of a built-in list, one of its settings. */
  async function editLast(device: (typeof devices)[number], step: number) {
    const { db, engine } = device;
    const source = () => engine.createJitenReaderBookSource(db, () => {});
    const kind = arg("dense") ? [0, 2, 3, 4][random(4)] : random(5);
    const [words, letters] = [1 + random(3), random(90)];
    const before = await db.getFirstAsync<any>("SELECT font_size FROM books WHERE id = ?", [BOOK]);
    // What an older build does wrong by itself, left out to see what remains.
    const isSkipped = ["sizes", "reads", "study", "lists", "lists"][kind];
    if (device.build === "old" && arg("old-without")?.split(",").includes(isSkipped)) return;
    if (kind === 0 && before) {
      const fontSize = 30 + step;
      does(device, `chooses size ${fontSize} (has ${before.font_size})`);
      sizes.choose(before.font_size, fontSize);
      await source().savePreferences({ bookId: BOOK, fontSize });
    } else if (kind === 1 && before) {
      const charOffset = 100 * (step + 1) + letters;
      does(device, `reads to ${charOffset}`);
      reads.push({ at: new TestDate().toISOString(), offset: charOffset });
      await source().saveProgress({ bookId: BOOK, charOffset, totalChars: 10000 });
    } else if (kind === 2) {
      const drizzle = engine.getUserDrizzle(db);
      const rows = await engine.nextSequentialCards(drizzle, N5, words, async (r: any) => r);
      for (const { id } of rows) {
        now += 10;
        await engine.answerInPlace(drizzle, N5, id, true);
      }
      const { place } = await listOf(db);
      does(device, `studies ${rows.length} words, now at ${place}`);
      furthest = Math.max(furthest, place);
      for (const word of await wordsBefore(db)) studied.add(word);
    } else {
      const column = kind === 3 ? "new_per_session" : "learning_steps";
      const value = kind === 3 ? 100 + step : `${step + 1}m`;
      await engine.changeList(engine.getUserDrizzle(db), N5, async (at: string) => {
        settings[column].choose((await listOf(db))[column], value);
        await db.runAsync(`UPDATE lists SET ${column} = ?, updated_at = ? WHERE id = ?`, [
          value,
          at,
          N5,
        ]);
      });
      does(device, `sets ${column} to ${value}`);
    }
  }
  for (let step = 0; step < STEPS; step++) {
    while (switches[0] === step) {
      switches.shift();
      const third = devices[2];
      const isOld = third.build === "new";
      third.engine = (isOld ? other : thisBuild)();
      // The steps that the build has beyond those that the database has had, as at its first start.
      const steps = (third.engine as any).USER_DB_MIGRATIONS as string[];
      for (const step of steps.slice(third.raw.pragma("user_version", { simple: true })))
        try {
          third.raw.exec(step);
        } catch (err: any) {
          if (!err.message.includes("duplicate column")) throw err;
        }
      if (steps.length > third.raw.pragma("user_version", { simple: true }))
        third.raw.pragma(`user_version = ${steps.length}`);
      third.db = third.engine.createTestDb(third.raw);
      third.build = isOld ? "old" : "new";
      does(third, isOld ? "loses the update" : "gets the update");
    }
    await show();
    const device = devices[random(devices.length)];
    const { db } = device;
    now += 1000 + random(2000) + leap;
    leap = 0;
    const at = new TestDate().toISOString();
    const isArriving = random(2);
    if (late.length > 0 && isArriving) late.shift()!();
    const drawn = random(30);
    // In rounds: all get in step, then several change something, then they sync with losses.
    if (arg("dense") === "2") {
      const part = step % 9;
      if (mayLose && drawn === 11) copy = cloud.serialize();
      if (mayLose && (drawn === 12 || (drawn === 13 && copy))) {
        cloud = drawn === 12 ? createSyncServer(clock) : createSyncServer(clock, copy);
        count[drawn === 12 ? "lost" : "copies"]++;
        trace("THE CLOUD IS LOST, OR AN OLDER COPY");
      }
      if (part === 0)
        for (const each of [...devices, ...devices]) {
          now += 11 * 60_000;
          await sync(each, true);
        }
      else if (part < 5) await editLast(device, step);
      else await sync(device);
      continue;
    }
    // Dense: almost only choices and syncs, and still a lost cloud, two at once and an edit during a sync.
    // Some sessions lie long back before anything else happens.
    if (drawn > 6 && drawn < 9 && step % 4 === 1) leap = 20 * 60_000;
    // With --books half of all is about books.
    const isBook = arg("books") !== undefined && drawn % 2 === 0 && drawn < 24;
    const action = isBook
      ? 9
      : !arg("dense") || (drawn > 10 && drawn < 16) || drawn === 29
        ? drawn
        : drawn < 11
          ? 20
          : drawn < 24
            ? 16
            : 20;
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
    } else if (action < 9 && step % 2 && device.engine.makeMissingSummaries) {
      // The app is ended in the midst of it.
      await db.runAsync(
        `INSERT INTO practice_events (id, entry_id, practice_mode, correct, reviewed_at, session_id, day_shift)
         VALUES (?, 1, 'flashcard', 1, ?, ?, 0)`,
        [`e${step}`, at, `s${step}`],
      );
      sessions.set(`made:${Math.floor(Date.parse(at) / 1000)}:s${step}`, at);
      withDays.add(`made:${Math.floor(Date.parse(at) / 1000)}:s${step}`);
    } else if (action < 9) {
      await db.runAsync(
        `INSERT INTO practice_sessions
           (id, session_id, practice_mode, started_at, duration_ms, total_items, correct_count)
         VALUES (?, ?, 'flashcard', ?, 0, 1, 1)`,
        [`s${step}`, `s${step}`, at],
      );
      sessions.set(`s${step}`, at);
      if (device.engine.makeMissingSummaries) {
        await db.runAsync("UPDATE practice_sessions SET days = '[[0,1,2,1,1,0,5]]' WHERE id = ?", [
          `s${step}`,
        ]);
        withDays.add(`s${step}`);
      }
    } else if (action === 9 && (step % 3 || (isBook && books.size > 4)) && books.size > 1) {
      // One that is there is deleted, or read on where it is not known to be deleted.
      const id = [...books].filter((each) => each !== BOOK)[random(books.size - 1)];
      const isDeleting = step % (isBook ? 2 : 3) === 1;
      const { changes } = await db.runAsync(
        `UPDATE books SET ${isDeleting ? "deleted_at = ?," : "char_offset = ?,"} updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
        [isDeleting ? at : step, at, id],
      );
      if (changes > 0) {
        if (isDeleting) count.deleted++;
        else if (fates.get(id)?.isDeleted) count.back++;
        fates.set(id, { at, isDeleted: isDeleting });
        does(device, `${isDeleting ? "deletes" : "reads on in"} ${id}`);
      }
    } else if (action === 9) {
      await db.runAsync(
        `INSERT INTO books (id, title, saved, raw_content, created_at, updated_at)
         VALUES (?, 'A book', 1, 'its text', ?, ?)`,
        [`b${step}`, at, at],
      );
      books.add(`b${step}`);
    } else if (action === 10) {
      await device.engine.deleteSelectedData(db, null, new Set(["practice"]));
      clearedAt = at;
    } else if (action === 11) {
      copy = cloud.serialize();
      trace("copy of the cloud");
    } else if (action === 12 && mayLose) {
      cloud = createSyncServer(clock);
      count.lost++;
      trace("THE CLOUD IS LOST");
    } else if (action === 13 && mayLose && copy) {
      cloud = createSyncServer(clock, copy);
      count.copies++;
      trace("AN OLDER COPY OF THE CLOUD");
    } else if (action === 14) {
      trace("two tabs of device 1:");
      await (args.includes("--no-tab")
        ? sync(devices[0])
        : Promise.all([sync(devices[0]), sync(tab)]));
    } else if (action === 15) {
      trace("at once:");
      if (args.includes("--in-turn")) {
        await sync(devices[0]);
        await sync(devices[1]);
      } else await Promise.all([sync(devices[0]), sync(devices[1])]);
    } else if (action < 20) await sync(device);
    else if (action < 29) await editLast(device, step);
    else {
      trace("during a sync:");
      const during = async () => {
        for (let n = random(60); n > 0; n--) await Promise.resolve();
        await editLast(device, step);
      };
      if (args.includes("--edits-first")) {
        await during();
        await sync(device);
      } else await Promise.all([sync(device), during()]);
    }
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
      if (round < 3) await show();
      // In the first round an older build can meet a cloud that only the others set up.
      if (round > 1 && !isOk) problems.push(`device ${i + 1} still fails in round ${round}`);
      if (round === rounds && alarms > before)
        problems.push(`device ${i + 1} still takes the cloud for lost`);
    }

  // A month later each syncs twice more.
  now += 31 * 86_400_000;
  for (let round = 5; round <= 6; round++)
    for (const device of devices) {
      now += 11 * 60_000;
      await sync(device, true);
    }

  // The book's place and size, and the built-in list.
  const last = reads.toSorted((a, b) => (a.at < b.at ? -1 : 1)).at(-1);
  const shown: string[] = [];
  for (const [i, { db }] of devices.entries()) {
    const book = await db.getFirstAsync<any>(
      "SELECT char_offset, font_size FROM books WHERE id = ?",
      [BOOK],
    );
    const list = await listOf(db);
    const words = await db.getAllAsync<any>(
      "SELECT entry_id FROM list_entries WHERE list_id = ? AND deleted_at IS NULL ORDER BY position, added_at, id LIMIT ?",
      [N5, list.place],
    );
    shown.push(JSON.stringify([book, list, words.map((word) => word.entry_id)]));
    const name = `device ${i + 1}`;
    if (last && book?.char_offset !== last.offset)
      problems.push(`BOOK PLACE: ${name} is at ${book?.char_offset} and not ${last.offset}`);
    if (!sizes.isRight(book?.font_size)) problems.push(`SIZE: ${name} has ${book?.font_size}`);
    if (list.place < furthest)
      problems.push(`LIST PLACE: ${name} is at ${list.place} and not ${furthest}`);
    const before = words
      .map((word) => word.entry_id)
      .toSorted()
      .join();
    if (before !== [...studied].toSorted().join())
      problems.push(`WORDS: ${name} has ${before} and not ${[...studied].toSorted()}`);
    for (const column of ["new_per_session", "learning_steps"] as const)
      if (!settings[column].isRight(list[column]))
        problems.push(`SETTING: ${name} has ${column} ${list[column]}`);
  }
  for (const [i, { db, engine }] of devices.entries()) {
    if (!engine.makeMissingSummaries) continue;
    const rows = await db.getAllAsync<any>("SELECT id FROM practice_sessions WHERE days IS NULL");
    const lacking = rows.filter(({ id }: any) => withDays.has(id));
    if (lacking.length > 0)
      problems.push(
        `DAYS: device ${i + 1} has sessions without their days: ${lacking.map(({ id }: any) => id)}`,
      );
  }
  if (new Set(shown).size > 1) problems.push(`APART: ${shown.join(" / ")}`);
  trace(`in the end ${shown[0]}`);
  const held: Record<string, Record<string, unknown>[]>[] = [];
  for (const { db } of devices)
    held.push({
      notes: await db.getAllAsync(CONTENTS.notes),
      sessions: await db.getAllAsync(CONTENTS.sessions),
      books: await db.getAllAsync(CONTENTS.books),
    });
  const rowsIn = (sql: string) => {
    try {
      return cloud.prepare(sql).all();
    } catch {
      problems.push("still: the cloud has no tables");
      return [];
    }
  };
  const there = Object.fromEntries(
    Object.entries(CONTENTS).map(([name, sql]) => [name, rowsIn(sql)]),
  ) as (typeof held)[number];
  let textsThere = new Set<string>();
  try {
    textsThere = new Set(
      cloud.prepare("SELECT id FROM books WHERE raw_content IS NOT NULL").pluck().all() as string[],
    );
  } catch {}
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
  for (const id of books) {
    const book = there.books.find((each: any) => each.id === id) as any;
    const isDeleted = fates.get(id)?.isDeleted ?? false;
    if (!book || (book.deleted_at !== null) !== isDeleted)
      problems.push(
        `book ${id} is ${book?.deleted_at ? "deleted" : "there"} and was ${isDeleted ? "deleted" : "read"} last`,
      );
    if (!isDeleted && book?.raw_content !== "its text") problems.push(`book ${id} is not whole`);
    // 31 days on, and after a sync: the text goes from the cloud if the build knows that, and nothing else does.
    const isGone = isDeleted && !textsThere.has(id);
    // An older phone can be the only one that had it.
    if (isDeleted && devices.every(({ engine }) => engine.dropsTexts) && !isGone && mode === "new")
      problems.push(`book ${id} still has its text`);
  }
  return problems;
}

// ---------------------------------------------------------------------------

async function main() {
  const beside = arg("beside");
  const mayLose = arg("no-loss") === undefined;
  const first = Number(arg("seed") ?? 1);
  const runs = Number(arg("runs") ?? Infinity);
  const until = performance.now() + Number(arg("seconds") ?? 60) * 1000;

  const mode = arg("mode") ?? "new";
  const source = arg("source");
  const thisBuild = source ? await loadCommit(source) : await loadEngine(ROOT);
  if (mode !== "new" && !beside) throw new Error("This mode needs --beside <commit>");
  const other = beside ? await loadCommit(beside) : await loadEngine(ROOT);
  listen();
  globalThis.Date = TestDate as DateConstructor;
  const KINDS = [
    "BOOK PLACE",
    "SIZE",
    "LIST PLACE",
    "WORDS",
    "SETTING",
    "APART",
    "DAYS",
    "session",
    "note",
    "book ",
    "still",
    "other",
  ];
  const byKind: Record<string, number> = {};
  let all = 0;
  let bad = 0;
  for (let seed = first; seed < first + runs && performance.now() < until; seed++) {
    const before = alarms;
    const problems = await runOnce(seed, [thisBuild, other], mode, mayLose);
    if (!mayLose && alarms > before) problems.push("still: the cloud was taken for lost");
    all++;
    if (problems.length === 0) continue;
    bad++;
    const kinds = new Set(
      problems.map(
        (p) =>
          KINDS.find((kind) => p.startsWith(kind) || (kind === "still" && p.includes("still"))) ??
          "other",
      ),
    );
    for (const kind of kinds) byKind[kind] = (byKind[kind] ?? 0) + 1;
    say(`seed ${seed} [${[...kinds].join(",")}]: ${problems.join("; ").slice(0, 400)}`);
  }
  say(
    `${mode}${mayLose ? "" : " --no-loss"}: ${all} runs, ${bad} wrong ${JSON.stringify(byKind)}; ${count.lost} lost, ${count.copies} older copies, ${count.failed} failed syncs, ${count.deleted} books deleted, ${count.back} read on after that`,
  );
}

void main();
