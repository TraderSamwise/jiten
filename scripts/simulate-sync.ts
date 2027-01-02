/**
 * Three devices and one cloud in random order: edits, deletions, a cleared history, a session in
 * which the app is ended, a book that is
 * read and set in another letter size, a built-in list that is studied and set up, syncs that are
 * cut off or not answered, two tabs of a browser, and a cloud that is lost or comes back as an
 * older copy. In the end all have to hold the same, and nothing may be missing.
 *
 *   yarn simulate:sync                        one minute of runs
 *   yarn simulate:sync --seed 381 --runs 1    one run again; --trace tells what happened in it
 *   yarn simulate:sync --no-loss              the cloud is never lost, and no device may think so
 *   yarn simulate:sync --beside 85218e50      three of four runs have that build on the third device:
 *                                             to the end, until it gets the update, or also after
 *                                             that, when the update is withdrawn and comes again
 *
 * What an older build cannot do is only reported, and so is what one of this build cannot: see
 * "Random runs" in docs/ARCHITECTURE.md. It takes any commit from the last update of Build 25
 * (c34c5680) on. A seed has the same edits in each of these ways.
 */
import type { Client } from "@libsql/client/web";
import Database from "better-sqlite3";
import type * as SQLite from "expo-sqlite";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import type * as BookSource from "../app/(tabs)/reader/book-source";
import type * as Drizzle from "../db/drizzle";
import type { WrappedUserDb } from "../db/user-db";
import type * as BuiltInLists from "../lib/seed-default-lists";
import type * as StudyPlace from "../lib/study-place";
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
  /^(react-native|expo-[\w-]+|@react-native-async-storage\/async-storage|@\/lib\/(sentry|clerk-instance)|@\/components\/GlobalErrorHandler)$/;

interface Engine
  extends
    Pick<typeof BookSource, "createJitenReaderBookSource">,
    Pick<typeof BuiltInLists, "makeDefaultListId" | "seedDefaultListsIfNeeded">,
    Pick<typeof Drizzle, "getUserDrizzle"> {
  createMigratedDb: () => Database.Database;
  createTestDb: (db?: Database.Database) => WrappedUserDb & { close: () => void };
  /** Null in a build that does not sync the built-in lists. */
  studyPlace: typeof StudyPlace | null;
  setDataOwner?: (db: WrappedUserDb, userId: string) => Promise<void>;
  /** Not in a build before January 2027. */
  makeMissingSummaries?: (db: WrappedUserDb) => Promise<void>;
  importBackup: (db: WrappedUserDb, file: string) => Promise<unknown>;
  deleteList: (db: WrappedUserDb, id: string) => Promise<void>;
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
    'export { importBackup } from "@/lib/data-backup";',
    'export { deleteList } from "@/lib/delete-list";',
    'export { createMigratedDb, createTestDb } from "@/test/test-db";',
    'export { createJitenReaderBookSource } from "@/app/(tabs)/reader/book-source";',
    'export { makeDefaultListId, seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";',
    'export { getUserDrizzle } from "@/db/drizzle";',
    has("lib/study-place.ts", "changeList")
      ? 'export * as studyPlace from "@/lib/study-place";'
      : "export const studyPlace = null;",
    has("db/data-owner.ts", "setDataOwner")
      ? 'export { setDataOwner } from "@/db/data-owner";'
      : "",
    has("db/missing-summaries.ts")
      ? 'export { makeMissingSummaries } from "@/db/missing-summaries";'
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
const inList = (id: string) => `SELECT lists.name, word.entry_id, reps FROM lists
  LEFT JOIN list_entries word ON word.list_id = lists.id AND word.deleted_at IS NULL
  LEFT JOIN srs_cards card ON card.list_id = lists.id AND card.entry_id = word.entry_id
    AND card.deleted_at IS NULL
  WHERE lists.id = '${id}' AND lists.deleted_at IS NULL ORDER BY 2`;
const CONTENTS = {
  notes: "SELECT literal, mnemonic, updated_at, deleted_at FROM user_kanji_notes ORDER BY 1",
  sessions: `SELECT id FROM practice_sessions WHERE ${IS_SHOWN} ORDER BY 1`,
  real: inList("own"),
  recovered: inList("recovered-own_"),
  books: `SELECT id, raw_content, updated_at, deleted_at FROM books WHERE is_default = 0 ORDER BY 1`,
};
const count = { lost: 0, copies: 0, failed: 0, deleted: 0 };

const BOOK = "the-book";
const WORDS = Array.from({ length: 60 }, (_, i) => i + 1);
/** A dictionary whose one list has these words. */
function dictionary(words: number[]): SQLite.SQLiteDatabase {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, priority INTEGER, jlpt_level INTEGER);
    CREATE TABLE kanji_characters (literal TEXT, frequency_rank INTEGER, jlpt_level INTEGER, grade INTEGER)`);
  words.forEach((id, i) => db.prepare("INSERT INTO entries VALUES (?, ?, 5)").run(id, -i));
  return {
    getAllAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
    getFirstAsync: async (sql: string, params: unknown[] = []) =>
      db.prepare(sql).get(...params) ?? null,
  } as unknown as SQLite.SQLiteDatabase;
}
/** The second device has the words the other way round, so a place alone says nothing. */
const DICTIONARIES = [WORDS, WORDS.toReversed(), WORDS].map(dictionary);

/** What was chosen one after the other. What somebody replaced who saw it must not come back. */
class Chosen {
  private all = new Set<string>();
  private replaced = new Set<string>();
  choose(before: unknown, after: unknown) {
    this.replaced.add(String(before));
    this.all.add(String(after));
  }
  isRight = (value: unknown) =>
    this.all.size === 0 || (this.all.has(String(value)) && !this.replaced.has(String(value)));
}

const diceFrom = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
};

/** How often the third device changes between the older build, which it starts on, and this one. */
const CHANGES = { alone: 0, beside: 0, updated: 1, withdrawn: 3 };
type Way = keyof typeof CHANGES;

interface Run {
  seed: number;
  thisBuild: () => Engine;
  other?: () => Engine;
  way: Way;
  mayLose: boolean;
  /** No two syncs at once, and none that arrives late. */
  isInTurn?: boolean;
  isTraced?: boolean;
  /** The second device was set up from the backup of the first, so the cloud takes them for one. */
  isCopy?: boolean;
}

interface Problems {
  /** Of what never goes wrong on this build. */
  always: string[];
  /** Of a size, a setting or a place, which two syncs at once or a lost cloud can take back. */
  choices: string[];
}

async function runOnce(run: Run): Promise<Problems> {
  const { seed, thisBuild, other, way, mayLose, isInTurn, isTraced } = run;
  // The edits have dice of their own, or they would be others wherever a sync goes another way.
  const random = diceFrom(seed);
  let syncs = 0;
  now = RealDate.UTC(2027, 0, 1);
  const clock = () => now;
  const trace = (what: string) =>
    isTraced && say(`  ${new TestDate().toISOString().slice(11, 23)} ${what}`);
  let cloud = createSyncServer(clock);
  let copy: Buffer | undefined;
  const late: (() => void)[] = [];
  const starts = [thisBuild, thisBuild, way === "alone" ? thisBuild : other!];
  const devices: (ReturnType<typeof install> & { name: string; raw: Database.Database })[] = [];
  const install = (load: () => Engine, raw: Database.Database) => {
    const engine = load();
    return { engine, db: engine.createTestDb(raw), isOlder: load === other };
  };
  for (const [i, load] of starts.entries()) {
    const raw = thisBuild().createMigratedDb();
    devices.push({ ...install(load, raw), raw, name: `device ${i + 1}` });
    await devices[i].engine.setDataOwner?.(devices[i].db, "me");
  }
  const tab = { ...devices[0], engine: thisBuild() };
  const atChange = diceFrom(seed + 1e6);
  const changes = Array.from({ length: CHANGES[way] }, () => 3 + atChange(STEPS - 5));

  const sync = async ({ db, engine, name }: (typeof devices)[number], isCalm = false) => {
    const chance = diceFrom(seed * 1000 + syncs++);
    const cutAt = isCalm || chance(4) ? 0 : 1 + chance(14);
    let asked = 0;
    const turso = connect(
      cloud,
      () => ++asked === cutAt,
      (arrive) => {
        if (isCalm || chance(8)) return false;
        if (chance(2) || isInTurn) arrive();
        else late.push(arrive);
        return true;
      },
    );
    now += 1000;
    // As the app does when it starts.
    if (isCalm || syncs % 3 === 0) await engine.makeMissingSummaries?.(db);
    const { ok } = await engine.sync(db, turso, { userId: "me", background: !chance(3) });
    if (!ok) count.failed++;
    trace(`${name} ${ok ? "syncs" : "breaks off a sync"}`);
    return ok;
  };

  const notes = new Map<string, { mnemonic?: string; deleted_at: string | null }>();
  const sessions = new Map<string, string>();
  const books = new Set([BOOK]);
  let clearedAt = "";
  const reads: { at: string; charOffset: number }[] = [];
  const sizes = new Chosen();
  const settings = { new_per_session: new Chosen(), learning_steps: new Chosen() };
  const studied = new Set<number>();

  const list = devices[0].engine.makeDefaultListId("JLPT N5 Words");
  const start = new TestDate().toISOString();
  await devices[0].db.runAsync(
    `INSERT INTO books (id, title, saved, raw_content, created_at, updated_at)
     VALUES (?, 'The book', 1, 'its text', ?, ?)`,
    [BOOK, start, start],
  );
  // A list of which the first or the second device restores a damaged file, with only its words and
  // older cards. In two of three runs the cloud has the real one, and else the other device alone,
  // until it compares. In three of four runs some device deletes the recovered list, if it has it by
  // then. The real one has to be whole everywhere in the end.
  const [damaged, intact] = seed % 2 && !run.isCopy ? [0, 1] : [1, 0];
  const isInCloud = seed % 3 > 0;
  const restoredAt = 5 + (seed % 20);
  const atDeletion = diceFrom(seed + 2e6);
  const deletedAt = restoredAt + atDeletion(12);
  const deletedBy = atDeletion(4);
  const ownWords = [1, 2, 3, 4, 5].map((entry_id) => ({
    ...{ id: `own-${entry_id}`, list_id: "own", entry_id, added_at: start },
    ...{ position: entry_id, updated_at: start, deleted_at: null },
  }));
  const cardsWith = (reps: number, updated_at: string) =>
    ownWords.map(({ entry_id }) => ({
      ...{ id: `card-${entry_id}`, list_id: "own", entry_id, due: start, state: 2 },
      ...{ stability: 1, difficulty: 1, elapsed_days: 0, scheduled_days: 1, lapses: 0, reps },
      ...{ created_at: start, updated_at, deleted_at: null },
    }));
  const addOwnList = async (db: WrappedUserDb) => {
    await db.runAsync(
      `INSERT INTO lists (id, name, created_at, updated_at) VALUES ('own', 'My list', ?, ?)`,
      [start, start],
    );
    for (const { id, entry_id, position } of ownWords)
      await db.runAsync(
        `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
         VALUES (?, 'own', ?, ?, ?, ?)`,
        [id, entry_id, start, position, start],
      );
    for (const card of cardsWith(9, new TestDate().toISOString()))
      await db.runAsync(
        `INSERT INTO srs_cards (${Object.keys(card)})
         VALUES (${Object.keys(card).map(() => "?")})`,
        Object.values(card),
      );
  };
  if (isInCloud) await addOwnList(devices[intact].db);
  for (const [i, { db, engine }] of devices.entries()) {
    now += 1000;
    await engine.seedDefaultListsIfNeeded(db, DICTIONARIES[i]);
    now += 1000;
    await engine.sync(db, connect(cloud), { userId: "me" });
    if (i > 0 || !run.isCopy) continue;
    const raw = new Database(devices[0].raw.serialize());
    Object.assign(devices[1], install(starts[1], raw), { raw });
  }
  if (!isInCloud) await addOwnList(devices[intact].db);

  const readChoices = async (db: WrappedUserDb) => {
    const book = await db.getFirstAsync<{ charOffset: number; fontSize: number }>(
      "SELECT char_offset AS charOffset, font_size AS fontSize FROM books WHERE id = ?",
      [BOOK],
    );
    const setUp = await db.getFirstAsync<Record<keyof typeof settings, unknown>>(
      "SELECT new_per_session, learning_steps FROM lists WHERE id = ?",
      [list],
    );
    const words = await db.getAllAsync<{ id: number }>(
      `SELECT entry_id AS id FROM list_entries WHERE list_id = ? AND deleted_at IS NULL
       ORDER BY position, added_at, id LIMIT (SELECT study_position FROM lists WHERE id = ?)`,
      [list, list],
    );
    return { book: book!, setUp: setUp!, words: words.map(({ id }) => id) };
  };

  /** One choice: a letter size, a page that is read, words of a list, or one of its settings. */
  async function choose({ db, engine, name }: (typeof devices)[number], step: number) {
    const [kind, howMany, letters] = [random(5), 1 + random(3), random(90)];
    const source = engine.createJitenReaderBookSource(db, () => {});
    const { book, setUp } = await readChoices(db);
    if (kind === 0) {
      const fontSize = 30 + step;
      sizes.choose(book.fontSize, fontSize);
      await source.savePreferences!({ bookId: BOOK, fontSize });
      return trace(`${name} changes the letter size from ${book.fontSize} to ${fontSize}`);
    }
    if (kind === 1) {
      const charOffset = 100 * (step + 1) + letters;
      reads.push({ at: new TestDate().toISOString(), charOffset });
      await source.saveProgress({ bookId: BOOK, charOffset, totalChars: 10000 });
      return trace(`${name} reads to ${charOffset}`);
    }
    if (!engine.studyPlace) return;
    const { answerInPlace, changeList, nextSequentialCards } = engine.studyPlace;
    const drizzle = engine.getUserDrizzle(db);
    if (kind === 2) {
      const rows = await nextSequentialCards(drizzle, list, howMany, async (next) => next);
      for (const { id, entry_id } of rows) {
        now += 10;
        await answerInPlace(drizzle, list, id, true);
        studied.add(entry_id);
      }
      return trace(`${name} studies the words ${rows.map((row) => row.entry_id).join(", ")}`);
    }
    const column = kind === 3 ? "new_per_session" : "learning_steps";
    const value = kind === 3 ? 100 + step : `${step + 1}m`;
    await changeList(drizzle, list, async (at) => {
      // As it is by now, since a sync can be running.
      settings[column].choose((await readChoices(db)).setUp[column], value);
      const sql = `UPDATE lists SET ${column} = ?, updated_at = ? WHERE id = ?`;
      return db.runAsync(sql, [value, at, list]);
    });
    trace(`${name} changes ${column} from ${setUp[column]} to ${value}`);
  }

  for (let step = 0; step < STEPS; step++) {
    for (const _ of changes.filter((at) => at === step)) {
      const { isOlder, raw } = devices[2];
      Object.assign(devices[2], install(isOlder ? thisBuild : other!, raw));
      trace(`device 3 ${isOlder ? "gets" : "loses"} the update`);
    }
    if (step === restoredAt) {
      const { db: own, engine, name } = devices[damaged];
      await sync(devices[damaged], true); // as the settings do
      await own.runAsync("DELETE FROM srs_cards WHERE list_id = 'own'");
      await own.runAsync("DELETE FROM lists WHERE id = 'own'");
      const srs_cards = cardsWith(2, start);
      const file = { version: 1, tables: { list_entries: ownWords, srs_cards } };
      await engine.importBackup(own, JSON.stringify(file));
      trace(`${name} restores the words of a list without it`);
      await sync(devices[damaged]); // as the settings do too, and this one may break off
    }
    if (step === deletedAt && deletedBy < devices.length) {
      const { db: own, engine, name } = devices[deletedBy];
      const sql = "SELECT id FROM lists WHERE name = 'Recovered list' AND deleted_at IS NULL";
      for (const { id } of await own.getAllAsync<{ id: string }>(sql)) {
        await engine.deleteList(own, id); // It looks like a leftover.
        count.deleted++;
        trace(`${name} deletes the recovered list`);
      }
    }
    const device = devices[random(devices.length)];
    const { db } = device;
    now += 1000 + random(2000);
    const at = new TestDate().toISOString();
    if (random(2)) late.shift()?.();
    const action = random(30);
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
        `INSERT INTO practice_events
           (id, entry_id, practice_mode, correct, reviewed_at, session_id, day_shift)
         VALUES (?, 1, 'flashcard', 1, ?, ?, 0)`,
        [`e${step}`, at, `s${step}`],
      );
      sessions.set(`made:${Math.floor(Date.parse(at) / 1000)}:s${step}`, at);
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
      trace("the cloud is lost");
    } else if (action === 13 && mayLose && copy) {
      cloud = createSyncServer(clock, copy);
      count.copies++;
      trace("an older copy of the cloud comes back");
    } else if (action === 14) await Promise.all([sync(devices[0]), sync(tab)]);
    else if (action === 15 && isInTurn) for (const each of devices.slice(0, 2)) await sync(each);
    else if (action === 15) await Promise.all([sync(devices[0]), sync(devices[1])]);
    else if (action < 22) await sync(device);
    else if (action < 29) await choose(device, step);
    else {
      const during = async () => {
        for (let n = random(60); n > 0; n--) await Promise.resolve();
        await choose(device, step);
      };
      await Promise.all([sync(device), during()]);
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
      // In the first round an older build can meet a cloud that only the others set up.
      if (round > 1 && !isOk) problems.push(`device ${i + 1} still fails in round ${round}`);
      if (round === rounds && alarms > before)
        problems.push(`device ${i + 1} still takes the cloud for lost`);
    }

  const choices: string[] = [];
  const last = reads.toSorted((a, b) => (a.at < b.at ? -1 : 1)).at(-1);
  const inOrder = (words: Iterable<number>) => [...words].toSorted((a, b) => a - b).join(" ");
  const shown = new Set<string>();
  for (const { db, name, engine } of devices) {
    const { book, setUp, words } = await readChoices(db);
    if (last && book.charOffset !== last.charOffset)
      choices.push(`${name} is at ${book.charOffset} and not ${last.charOffset} in the book`);
    if (!sizes.isRight(book.fontSize)) choices.push(`${name} has the letter size ${book.fontSize}`);
    if (!engine.studyPlace) continue;
    if (inOrder(words) !== inOrder(studied))
      choices.push(`${name} counts [${inOrder(words)}] as studied and not [${inOrder(studied)}]`);
    for (const column of ["new_per_session", "learning_steps"] as const)
      if (!settings[column].isRight(setUp[column]))
        choices.push(`${name} has ${column} at ${setUp[column]}`);
    shown.add(JSON.stringify([book, setUp, words]));
  }
  if (shown.size > 1) problems.push("the devices differ in the book or the list");

  const held: Record<string, Record<string, unknown>[]>[] = [];
  for (const { db } of devices)
    held.push({
      notes: await db.getAllAsync(CONTENTS.notes),
      sessions: await db.getAllAsync(CONTENTS.sessions),
      books: await db.getAllAsync(CONTENTS.books),
      real: await db.getAllAsync(CONTENTS.real),
      recovered: await db.getAllAsync(CONTENTS.recovered),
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
  const isWhole = there.real.every(
    ({ name, entry_id, reps }, i) => name === "My list" && entry_id === i + 1 && reps === 9,
  );
  if (!isWhole || there.real.length !== ownWords.length)
    problems.push(`the list is ${JSON.stringify(there.real)}`);
  for (const id of books)
    if (there.books.find((book) => book.id === id)?.raw_content !== "its text")
      problems.push(`book ${id} is not whole`);
  return { always: problems, choices };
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
        ["archive", beside, "app", "components", "db", "lib", "packages", "stores", "test"],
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
  const names: Record<Way, string> = {
    alone: "this build alone",
    beside: `beside ${beside}`,
    updated: `${beside} that gets the update`,
    withdrawn: `${beside} that gets it, loses it and gets it again`,
  };
  // Older ones cannot open a database that another build has used.
  const canChange = other?.().studyPlace;
  const ways: Way[] = canChange
    ? ["alone", "beside", "updated", "withdrawn"]
    : other
      ? ["alone", "beside"]
      : ["alone"];
  const results = new Map(ways.map((way) => [way, { all: 0, wrong: 0, undone: 0, known: 0 }]));
  for (let seed = first; seed < first + runs && performance.now() < until; seed++) {
    const way = ways[seed % ways.length];
    const run = { seed, thisBuild, other, way, mayLose, isTraced: arg("trace") !== undefined };
    if (arg("one-mark") !== undefined) Object.assign(run, { isCopy: true });
    const before = alarms;
    const { always, choices } = await runOnce(run);
    if (!mayLose && alarms > before) always.push("the cloud was taken for lost");
    const result = results.get(way)!;
    result.all++;
    if (always.length + choices.length === 0) continue;
    const isKnown = async () => {
      const calm = { ...run, mayLose: false, isInTurn: true, isTraced: false };
      return (await runOnce(calm)).choices.length === 0;
    };
    if (always.length > 0) result.wrong++;
    else if (await isKnown()) {
      result.known++;
      continue;
    } else result.undone++;
    if (result.wrong + result.undone <= 10)
      say(`seed ${seed}, ${names[way]}: ${[...always, ...choices].join("; ")}`);
  }
  for (const [way, { all, wrong, undone, known }] of results)
    if (all > 0)
      say(
        `${names[way]}: ${all} runs, ${wrong} with something wrong, ${undone} with a choice undone, ` +
          `${known} more only by syncs at once, a late one or a lost cloud`,
      );
  say(`${count.lost} clouds lost, ${count.copies} older copies, ${count.failed} syncs that failed`);
  say(`${count.deleted} recovered lists deleted`);
  const alone = results.get("alone")!;
  if (alone.wrong + alone.undone > 0) process.exitCode = 1;
}

void main();
