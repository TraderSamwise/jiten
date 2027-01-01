/** The files that the user gets, as both platforms write them. */
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import type { DocumentPickerAsset } from "expo-document-picker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import { createMigratedDb, createTestDb, withStatements } from "@/test/test-db";
import { makeBackupFile } from "./backup-file";
import { fileOfText, openBackup, UnreadableBackupError } from "./backup-reader";
import { importBackup } from "./data-backup";
import { attemptBackup } from "@/test/backup";
import { makeFile as makeOnPhone, withPickedFile as pickedOnPhone } from "./file-transfer.native";
import { makeFile as makeInBrowser, withPickedFile as pickedInBrowser } from "./file-transfer.web";
import { jsonPieces, PIECE_LENGTH } from "./json-pieces";

const phone = vi.hoisted(() => ({
  cache: "",
  free: Infinity,
  os: "ios",
  action: "sharedAction",
  shareError: null as object | null,
  isReadOnly: false,
  open: 0,
  shared: [] as string[],
  share: (_uri: string) => {},
}));

vi.mock("expo-file-system", async () => {
  const [files, paths, urls] = [
    await import("node:fs"),
    await import("node:path"),
    await import("node:url"),
  ];
  class File {
    at: string;
    constructor(directory: string, name?: string) {
      // The picker gives the address of a file.
      this.at = name ? paths.join(directory, name) : urls.fileURLToPath(directory);
    }
    get uri() {
      return urls.pathToFileURL(this.at).href;
    }
    get exists() {
      return files.existsSync(this.at);
    }
    get size() {
      return files.statSync(this.at).size;
    }
    create({ overwrite }: { overwrite: boolean }) {
      // As on iOS, which does not say so.
      if (phone.isReadOnly) return;
      files.writeFileSync(this.at, "", { flag: overwrite ? "w" : "wx" });
    }
    open() {
      const handle = files.openSync(this.at, "r+");
      phone.open++;
      return {
        offset: 0,
        readBytes(length: number) {
          const bytes = new Uint8Array(length);
          const count = files.readSync(handle, bytes, 0, length, this.offset);
          this.offset += count;
          return bytes.subarray(0, count);
        },
        writeBytes: (bytes: Uint8Array) => {
          phone.free -= bytes.length;
          if (phone.free < 0) throw new Error("No space left on device");
          files.writeSync(handle, bytes);
        },
        close: () => {
          phone.open--;
          files.closeSync(handle);
        },
      };
    }
    delete() {
      files.rmSync(this.at);
    }
    move(to: File) {
      if (to.exists) throw new Error("The destination exists");
      files.renameSync(this.at, to.at);
      this.at = to.at;
    }
  }
  return {
    File,
    Paths: {
      get cache() {
        return phone.cache;
      },
    },
  };
});
vi.mock("expo-sharing", () => ({ shareAsync: async (uri: string) => phone.share(uri) }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return phone.os;
    },
  },
  Share: {
    dismissedAction: "dismissedAction",
    share: async ({ url }: { url: string }) => {
      if (phone.shareError) throw phone.shareError;
      phone.share(url);
      return { action: phone.action };
    },
  },
}));

beforeEach(() => {
  phone.cache = fs.mkdtempSync(path.join(tmpdir(), "jiten-cache-"));
  Object.assign(phone, { free: Infinity, os: "ios", action: "sharedAction", shared: [] });
  Object.assign(phone, { shareError: null, isReadOnly: false });
  phone.share = (uri) => void phone.shared.push(fs.readFileSync(fileURLToPath(uri), "utf8"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(phone.cache, { recursive: true });
});

/** A browser in which a click on a link downloads it. */
function browser() {
  const downloads: { name: string; blob: Blob }[] = [];
  let blob: Blob;
  const link = {
    download: "",
    click: () => void downloads.push({ name: link.download, blob }),
  };
  vi.stubGlobal("document", {
    createElement: () => link,
    body: { appendChild() {}, removeChild() {} },
  });
  vi.spyOn(URL, "createObjectURL").mockImplementation((of) => ((blob = of as Blob), "blob:"));
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  return downloads;
}

describe("JSON in pieces", () => {
  it.each([
    [{}],
    [{ a: [], b: {}, c: null, d: '"漢字\n\ud800' }],
    [
      {
        skipped: undefined,
        tables: { lists: [{ id: 1, x: undefined }, null, undefined, [1, [2]]] },
      },
    ],
    [{ list: { faces: ["kanji"] }, history: { cards: [{ logs: [{ n: 1 }, { n: 2 }] }] }, last: 0 }],
  ])("is what JSON.stringify makes (%#)", (value) => {
    expect([...jsonPieces(value)].join("")).toBe(JSON.stringify(value));
  });

  it("never holds much more than one piece and one item", () => {
    const item = "x".repeat(1000);
    const value = { tables: { rows: Array.from({ length: 5000 }, () => item) } };
    const pieces = [...jsonPieces(value)];
    expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThan(PIECE_LENGTH + 2000);
    expect(pieces.join("")).toBe(JSON.stringify(value));
  });
});

const saveOnPhone = async (...file: Parameters<typeof makeOnPhone>) =>
  (await makeOnPhone(...file)).share();

describe("a backup file", () => {
  it("names the columns of a table once, and gives back all that was in the app", async () => {
    const [old, fresh] = [createTestDb(), createTestDb()];
    await importBackup(old, fixture("december-2026-indented"));
    await old.runAsync(
      `INSERT INTO books (id, title, raw_content, created_at, updated_at, deleted_at)
       VALUES ('gone', '本', 'its text', '2026-01-01', '2026-01-02', '2026-01-02')`,
    );
    const backup = await attemptBackup(old);
    const downloads = browser();
    const made = await makeBackupFile(old);
    expect(made).toMatchObject({ failed: [], succeeded: backup.succeeded });
    expect(downloads).toEqual([]);
    await made.share();
    expect(downloads).toHaveLength(1);
    expect(downloads[0].name).toMatch(/^jiten-backup-\d{4}-\d\d-\d\d\.json$/);

    const file = await downloads[0].blob.text();
    const { version, data, counts, tables } = JSON.parse(file);
    expect(version).toBe(2);
    // Builds that know only the first layout look for this, and then take nothing.
    expect(tables).toBeUndefined();
    expect(Object.keys(data)).toEqual(backup.succeeded);
    expect(counts).toMatchObject({ lists: 3, review_logs: 6, books: 2, course_progress: 0 });
    expect(file.match(/"flashcard_mode"/g)).toHaveLength(1);
    expect(file).not.toContain("its text");

    expect(await importBackup(fresh, file)).toMatchObject({ failed: [], refusedRows: 0 });
    // Each device gives the words of a built-in list ids of its own.
    const shared = ({ tables }: typeof backup) => ({
      ...tables,
      list_entries: tables.list_entries.map(({ id, ...word }) =>
        word.list_id === "own" ? { id, ...word } : word,
      ),
    });
    expect(shared(await attemptBackup(fresh))).toEqual(shared(backup));
    for (const db of [old, fresh]) db.close();
  });

  it("holds a long history once, which is read some thousand rows at a time", async () => {
    const db = createTestDb();
    await importBackup(db, fixture("december-2026-indented"));
    await db.runAsync(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12000)
       INSERT INTO practice_events (id, entry_id, practice_mode, correct, reviewed_at)
       SELECT 'many' || i, i, 'flashcard', 1, '2026-12-30' FROM n`,
    );
    await db.runAsync("DELETE FROM practice_events WHERE entry_id % 7 = 3");
    const all = await db.getAllAsync<{ id: string }>(
      "SELECT id FROM practice_events ORDER BY rowid",
    );
    let largest = 0;
    const watched = withStatements(db, (own) => ({
      getAllAsync: async (sql, params) => {
        const rows = await own.getAllAsync<any>(sql, params);
        if (/FROM practice_events/.test(sql)) largest = Math.max(largest, rows.length);
        return rows;
      },
    }));
    const downloads = browser();
    await (await makeBackupFile(watched)).share();
    const { historyOf } = await openBackup(fileOfText(await downloads[0].blob.text()));
    const ids: string[] = [];
    for await (const rows of historyOf("practice_events")) ids.push(...rows.map((row) => row.id));
    expect(ids).toEqual(all.map(({ id }) => id));
    expect(largest).toBe(5001); // With the row that tells the end.
    db.close();
  });

  it("is whole also if some tables could not be read, and says which", async () => {
    const db = createTestDb();
    await importBackup(db, fixture("december-2026-indented"));
    const failing = withStatements(db, (own) => ({
      getAllAsync: async (sql, params) => {
        if (/FROM (lists|game_scores)/.test(sql)) throw new Error("locked");
        return own.getAllAsync<any>(sql, params);
      },
    }));
    const downloads = browser();
    const made = await makeBackupFile(failing);
    expect(made.failed).toEqual(["lists", "game_scores"]);
    await made.share();
    const text = await downloads[0].blob.text();
    const { tables, history } = await openBackup(fileOfText(text));
    expect(tables.lists).toBeUndefined();
    expect(tables.srs_cards).toHaveLength(2);
    expect(history).toEqual({ review_logs: 6, practice_events: 6 });
    db.close();
  });
});

it("has the names of the columns also if the first pages of a table are damaged", async () => {
  const db = createMigratedDb();
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
    INSERT INTO practice_events (id, entry_id, practice_mode, correct, reviewed_at)
      SELECT 'e' || i, i, 'flashcard', 1, '2026-12-30' FROM n`);
  const pages = db
    .prepare(
      "SELECT pageno FROM dbstat WHERE name = 'practice_events' AND pagetype = 'leaf' ORDER BY path",
    )
    .pluck()
    .all() as number[];
  const file = db.serialize();
  db.close();
  for (const page of pages.slice(0, 2)) file.fill(0xa5, (page - 1) * 4096, page * 4096);
  const [damaged, fresh] = [createTestDb(new Database(file)), createTestDb()];
  const downloads = browser();
  const made = await makeBackupFile(damaged);
  expect(made.failed).toEqual(["some practice_events"]);
  const [{ rows }] = made.unread;
  await made.share();
  await importBackup(fresh, fileOfText(await downloads[0].blob.text()));
  const kept = await fresh.getAllAsync<{ id: string; entry_id: number }>(
    "SELECT id, entry_id FROM practice_events ORDER BY entry_id",
  );
  expect(kept).toHaveLength(2000 - rows!);
  expect(kept.at(-1)).toEqual({ id: "e2000", entry_id: 2000 });
  for (const one of [damaged, fresh]) one.close();
});

it("gives a book with an empty text back as it was", async () => {
  const [db, fresh] = [createTestDb(), createTestDb()];
  await db.runAsync(
    `INSERT INTO books (id, title, raw_content, created_at, updated_at)
     VALUES ('b', 'B', '', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
  );
  const downloads = browser();
  await (await makeBackupFile(db)).share();
  await importBackup(fresh, fileOfText(await downloads[0].blob.text()));
  expect(await fresh.getAllAsync("SELECT raw_content FROM books")).toEqual([{ raw_content: "" }]);
  for (const one of [db, fresh]) one.close();
});

it("does not take rows without the names of their columns", async () => {
  const text = JSON.stringify({
    version: 2,
    data: { lists: { columns: [], rows: [[], []] } },
    counts: { lists: 2 },
  });
  await expect(openBackup(fileOfText(text))).rejects.toThrow(UnreadableBackupError);
});

/** Restores a file as the page does, once picked. */
const restoreOn = {
  phone: async (db: WrappedUserDb, text: string) => {
    const at = path.join(phone.cache, "picked.json");
    fs.writeFileSync(at, text);
    return pickedOnPhone({ uri: pathToFileURL(at).href } as DocumentPickerAsset, (file) =>
      importBackup(db, file),
    );
  },
  browser: (db: WrappedUserDb, text: string) =>
    pickedInBrowser({ file: new File([text], "picked.json") } as DocumentPickerAsset, (file) =>
      importBackup(db, file),
    ),
};

/** Each written by the app of its time, from the same few rows. */
const FORMATS = [
  "march-2026",
  "december-2026-indented",
  "january-2027-compact",
  "january-2027-columns",
];
const fixture = (name: string) =>
  fs.readFileSync(path.resolve(__dirname, `../test/fixtures/backups/${name}.json`), "utf8");

describe.each(["phone", "browser"] as const)("a file picked in a %s", (place) => {
  it.each(FORMATS)("of %s is restored with all that it has", async (name) => {
    const db = createTestDb();
    const text = fixture(name);
    const result = await restoreOn[place](db, text);
    expect(result).toMatchObject({ failed: [], refusedRows: 0 });
    const all = async (sql: string) =>
      (await db.getAllAsync<object>(sql)).map((row) => Object.values(row));
    expect(
      await all("SELECT id, name, study_position FROM lists ORDER BY created_at, name"),
    ).toEqual([
      ["default-jlpt-n4-words", "JLPT N4 Words", 0],
      ["default-jlpt-n5-words", "JLPT N5 Words", 2],
      ["own", 'Words from "こころ" {1}', 0],
    ]);
    expect(
      await all("SELECT entry_id, kanji_literal FROM list_entries ORDER BY list_id, position"),
    ).toEqual([...[1000, 1001, 1002, 2000, 2001].map((id) => [id, null]), [0, "水"]]);
    expect(await all("SELECT id, stability, lapses FROM srs_cards ORDER BY id")).toEqual([
      ["card-0", 4.25, 0],
      ["card-1", 4.25, 1],
    ]);
    // In March a backup did not have the texts yet.
    const hasText = name !== "march-2026";
    expect(await all("SELECT title, raw_content, char_offset FROM books")).toEqual([
      ["こころ", hasText ? "私はその人を常に\n「先生」と呼んでいた。\t}],{" : null, 12],
    ]);
    expect(await all("SELECT mnemonic FROM user_kanji_notes")).toEqual([["Water *flows* — 𠮷"]]);
    const { tables, historyOf } = await openBackup(fileOfText(text));
    for (const table of ["review_logs", "practice_events"])
      for await (const rows of historyOf(table)) tables[table] = rows;
    const inOrder = (rows: { id: string }[]) => rows.sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const table of ["review_logs", "practice_events", "practice_sessions", "game_scores"])
      if (tables[table])
        expect(
          inOrder(await db.getAllAsync(`SELECT ${Object.keys(tables[table][0])} FROM ${table}`)),
        ).toEqual(inOrder(tables[table]));
    expect(phone.open).toBe(0);
    db.close();
  });

  it.each(FORMATS)("of %s changes nothing if it is cut off or from a newer app", async (name) => {
    const db = createTestDb();
    await restoreOn[place](db, fixture(name));
    await db.runAsync("INSERT INTO sync_meta VALUES ('last_pushed_at', '2026-12-31')");
    await db.runAsync("UPDATE lists SET name = 'mine', updated_at = '2026-01-01' WHERE id = 'own'");
    const everything = async () => {
      const tables = await db.getAllAsync<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      );
      return Promise.all(tables.map(({ name }) => db.getAllAsync(`SELECT * FROM ${name}`)));
    };
    const before = await everything();
    const text = fixture(name);
    const broken = [
      ...[0, 0.1, 0.5, 0.8, 0.99].map((part) => text.slice(0, Math.floor(text.length * part))),
      text.replace('"typed_answer"', "typed_answer").replace('"rating"', "rating"),
      text.replace(/"version": ?\d/, '"version":3'),
    ];
    for (const file of broken)
      await expect(restoreOn[place](db, file)).rejects.toThrow(UnreadableBackupError);
    await expect(restoreOn[place](db, broken.at(-1)!)).rejects.toThrow("Update the app");
    expect(await everything()).toEqual(before);
    expect(phone.open).toBe(0);
    db.close();
  });
});

it("says of a backup that is all there already that nothing was added", async () => {
  const db = createTestDb();
  const text = fixture("january-2027-compact");
  const { tables } = JSON.parse(text);
  const rows = Object.values<unknown[]>(tables).reduce((sum, table) => sum + table.length, 0);
  expect(await importBackup(db, text)).toMatchObject({ totalRows: rows, keptRows: 0 });
  expect(await importBackup(db, text)).toMatchObject({ totalRows: 0, keptRows: rows });
  await db.runAsync("DELETE FROM practice_events WHERE id IN ('event-1', 'event-4')");
  await db.runAsync("DELETE FROM game_scores");
  expect(await importBackup(db, text)).toMatchObject({ totalRows: 3, keptRows: rows - 3 });
  db.close();
});

it("takes a row once that the history of a damaged device has twice, far from each other", async () => {
  const db = createTestDb();
  const { tables } = JSON.parse(fixture("january-2027-compact"));
  const [log] = tables.review_logs;
  const [event] = tables.practice_events;
  const many = (row: object, name: string) =>
    Array.from({ length: 6000 }, (_, i) => ({ ...row, id: `${name}${i}` }));
  tables.review_logs = [log, ...many(log, "l"), log];
  tables.practice_events = [event, ...many(event, "e"), event];
  const text = JSON.stringify({ version: 1, tables });
  const { historyOf } = await openBackup(fileOfText(text));
  for (const table of ["review_logs", "practice_events"]) {
    let batches = 0;
    for await (const rows of historyOf(table)) batches += rows.length > 0 ? 1 : 0;
    expect(batches).toBeGreaterThan(1);
  }
  const counts = { failed: [], refusedRows: 0, keptRows: 2 };
  expect(await importBackup(db, text)).toMatchObject(counts);
  for (const [table, row] of Object.entries({ review_logs: log, practice_events: event })) {
    const columns = Object.keys(row);
    expect(await db.getAllAsync(`SELECT ${columns} FROM ${table} WHERE id = ?`, [row.id])).toEqual([
      row,
    ]);
    expect(await db.getAllAsync(`SELECT id FROM ${table}`)).toHaveLength(6001);
  }
  db.close();
});

it("a restore is undone if the file can no longer be read in the midst of it", async () => {
  const db = createTestDb();
  const bytes = new TextEncoder().encode(fixture("december-2026-indented"));
  let reads = 0;
  const file = {
    size: bytes.length,
    read: async (from: number, length: number) => {
      // Once to the end, and then again for the history.
      if (++reads > 1) throw new Error("The file is gone.");
      return bytes.subarray(from, from + length);
    },
  };
  await expect(importBackup(db, file)).rejects.toThrow("The file is gone.");
  expect(reads).toBe(2);
  for (const table of ["lists", "srs_cards", "sync_meta"])
    expect(await db.getAllAsync(`SELECT * FROM ${table}`)).toEqual([]);
  db.close();
});

const failing = function* () {
  yield "[1,";
  throw new Error("out of memory");
};

describe("in a browser", () => {
  it("downloads nothing if a piece could not be made", async () => {
    const downloads = browser();
    await expect(makeInBrowser("a.json", failing(), "application/json")).rejects.toThrow("memory");
    expect(downloads).toEqual([]);
  });

  it("downloads nothing if the browser has no room for the pieces", async () => {
    const downloads = browser();
    vi.spyOn(Blob.prototype, "arrayBuffer").mockRejectedValue(new Error("could not be read"));
    await expect(makeInBrowser("a.json", ["[1]"], "application/json")).rejects.toThrow("read");
    expect(downloads).toEqual([]);
  });
});

describe("on a phone", () => {
  const inCache = () => fs.readdirSync(phone.cache);

  it.each(["ios", "android"])("shares the whole file, also a second time (%s)", async (os) => {
    phone.os = os;
    await saveOnPhone("a.json", ["[1,", "2]"], "application/json");
    await saveOnPhone("a.json", ['["漢', '字"]'], "application/json");
    expect(phone.shared).toEqual(["[1,2]", '["漢字"]']);
    expect(inCache()).toEqual(["a.json"]);
  });

  it("leaves nothing behind when the phone is full, and shares nothing", async () => {
    await saveOnPhone("a.json", ["[1]"], "application/json");
    phone.free = 5;
    const saving = saveOnPhone("a.json", ["[1,", "2,3,4,5]"], "application/json");
    await expect(saving).rejects.toThrow("No space");
    expect(phone.shared).toEqual(["[1]"]);
    expect(inCache()).toEqual([]);
  });

  it("leaves nothing behind when a piece could not be made", async () => {
    await expect(saveOnPhone("a.json", failing(), "application/json")).rejects.toThrow("memory");
    expect(inCache()).toEqual([]);
  });

  it("gives a file its name only when it is complete", async () => {
    const seen: string[][] = [];
    const pieces = function* () {
      yield "[";
      seen.push(inCache());
      yield "]";
    };
    await saveOnPhone("a.json", pieces(), "application/json");
    expect(seen).toEqual([[expect.stringMatching(/^unfinished-export-\d+$/)]]);
  });

  it("makes several files at once, also of one name", async () => {
    const slowly = async function* (text: string) {
      for (const piece of text) yield await new Promise<string>((go) => setTimeout(go, 1, piece));
    };
    const saved = await Promise.allSettled([
      saveOnPhone("a.json", slowly("[1,2,3]"), "application/json"),
      saveOnPhone("b.json", failing(), "application/json"),
      saveOnPhone("c.json", slowly("[4]"), "application/json"),
      saveOnPhone("a.json", slowly("[5]"), "application/json"),
    ]);
    expect(saved.map(({ status }) => status)).toEqual([
      ...["fulfilled", "rejected", "fulfilled", "fulfilled"],
    ]);
    expect(phone.shared.sort()).toEqual(["[1,2,3]", "[4]", "[5]"]);
    expect(inCache()).toEqual(["a.json", "c.json"]);
  });

  it("does not wait for a file whose pieces wait for it", async () => {
    let made = () => {};
    const other = new Promise<void>((go) => (made = go));
    const waiting = async function* () {
      yield "[1,";
      await other;
      yield "2]";
    };
    const first = saveOnPhone("a.json", waiting(), "application/json");
    await saveOnPhone("b.json", ["[3]"], "application/json");
    made();
    await first;
    expect(phone.shared).toEqual(["[3]", "[1,2]"]);
  });

  it("says why, if the file cannot be made or shared", async () => {
    phone.isReadOnly = true;
    const saving = () => saveOnPhone("a.json", ["[]"], "application/json");
    await expect(saving()).rejects.toThrow("no such file or directory, open");
    phone.isReadOnly = false;
    // React Native rejects with the native error as a plain object.
    phone.shareError = { code: "ECOCOA", message: "The app could not take the file." };
    const err = await saving().catch((reason: unknown) => reason);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("The app could not take the file.");
  });

  it("says so when the user closes the share sheet", async () => {
    phone.action = "dismissedAction";
    await expect(saveOnPhone("a.json", ["[]"], "application/json")).rejects.toThrow("cancelled");
  });
});
