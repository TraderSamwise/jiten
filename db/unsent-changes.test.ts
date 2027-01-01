/**
 * Changes that used to stay on the device that made them, or that a new device
 * sent by mistake. Runs the real sync engine and the app's own writers; the
 * cloud is one more in-memory database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUserDrizzle } from "@/db/drizzle";
import { REFUSED_KEY, sync } from "@/db/sync-engine";
import { COMPARED_VERSION_KEY, setSyncMeta } from "@/db/sync-local";
import { softDelete } from "@/db/sync-helpers";
import {
  hasRefusedChanges,
  hasUnsentChanges,
  noteRemovedBooks,
  needsCloud,
  queueUnsentChanges,
} from "@/db/unsent-changes";
import { buildListExport, importListToDb, type JitenExportFile } from "@/lib/list-transfer";
import { logSessionSummary } from "@/lib/practice-logger";
import { capUnsaved, setBookSaved } from "@/lib/saved-books";
import { makeDefaultListId, seedDefaultBookIfNeeded } from "@/lib/seed-default-lists";
import { cloudFor } from "@/test/local-cloud";
import { createTestDb } from "@/test/test-db";

vi.mock("@/db/data-owner", () => ({ requireOwner: async () => {} }));

type TestDb = ReturnType<typeof createTestDb>;

const OLD = "2025-06-01T00:00:00.000Z";
const STARTER = makeDefaultListId("yume-juuya");

const open: TestDb[] = [];
function device(): TestDb {
  const db = createTestDb();
  open.push(db);
  return db;
}

const pass = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
const now = () => new Date().toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01T00:00:00.000Z") });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (open.length) open.pop()!.close();
});

async function oldSyncOk(db: TestDb, cloud: TestDb, onPulled?: () => Promise<void>) {
  pass(1);
  const result = await sync(db, cloudFor(cloud), { userId: "me", onPullApplied: onPulled });
  expect(result).toMatchObject({ ok: true });
  pass(1);
}
/** As SyncProvider does it. */
async function syncOk(db: TestDb, cloud: TestDb) {
  await noteRemovedBooks(db, cloudFor(cloud));
  await oldSyncOk(db, cloud, () => noteRemovedBooks(db, cloudFor(cloud)));
}

async function ids(db: TestDb, table: string, where = "1") {
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM ${table} WHERE ${where} ORDER BY id`,
  );
  return rows.map((row) => row.id);
}

describe("practice sessions", () => {
  const finish = (db: TestDb, sessionId: string, startedAt: string) =>
    logSessionSummary(getUserDrizzle(db), {
      sessionId,
      listId: "l",
      practiceMode: "flashcard",
      startedAt,
      durationMs: Date.now() - Date.parse(startedAt),
      totalItems: 10,
      correctCount: 8,
    });

  it("reach the other device when both synced during the session", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    const startedAt = now();
    pass(30);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    pass(30);
    await finish(a, "s1", startedAt);
    await syncOk(a, cloud);
    expect(await ids(cloud, "practice_sessions")).toHaveLength(1);
    await syncOk(b, cloud);
    expect(await b.getAllAsync("SELECT * FROM practice_sessions")).toEqual(
      await a.getAllAsync("SELECT * FROM practice_sessions"),
    );

    // Sent once, not on every sync after it.
    pass(30);
    expect(await sync(a, cloudFor(cloud), { userId: "me" })).toMatchObject({ pushed: 0 });
  });

  it("are sent when the clock was set back during the session", async () => {
    const [a, cloud] = [device(), device()];
    const startedAt = now();
    vi.setSystemTime(Date.now() - 5000);
    await finish(a, "s1", startedAt);
    pass(30);
    await syncOk(a, cloud);
    expect(await ids(cloud, "practice_sessions")).toHaveLength(1);
  });
});

/** A list with one studied card, as another user's export file. */
async function studiedList(): Promise<JitenExportFile> {
  const db = device();
  await db.runAsync(
    `INSERT INTO lists (id, name, flashcard_mode, created_at, updated_at)
     VALUES ('src', 'Verbs', 'srs', ?, ?)`,
    [OLD, OLD],
  );
  for (const entry of [1, 2]) {
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at, position)
       VALUES (?, 'src', ?, ?, ?, ?)`,
      [`e${entry}`, entry, OLD, OLD, entry],
    );
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES (?, ?, 'src', ?, 12, 5, 3, 9, 7, 1, 2, ?, ?)`,
      [`c${entry}`, entry, OLD, OLD, OLD],
    );
  }
  return buildListExport(db, "src", true);
}

describe("a list imported with its study history", () => {
  it("reaches the other device with its cards", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    await importListToDb(a, await studiedList(), true);
    await syncOk(a, cloud);
    await syncOk(b, cloud);

    const cards = "SELECT entry_id, reps, stability, due, created_at FROM srs_cards ORDER BY 1";
    expect(await ids(b, "list_entries")).toHaveLength(2);
    expect(await b.getAllAsync(cards)).toEqual(await a.getAllAsync(cards));
    expect(await b.getAllAsync(cards)).toEqual([
      { entry_id: 1, reps: 7, stability: 12, due: OLD, created_at: OLD },
      { entry_id: 2, reps: 7, stability: 12, due: OLD, created_at: OLD },
    ]);
  });
});

async function addBook(db: TestDb, id: string, saved: 0 | 1, createdAt = now()) {
  await db.runAsync(
    `INSERT INTO books (id, title, source, raw_content, saved, created_at, updated_at)
     VALUES (?, ?, 'aozora', ?, ?, ?, ?)`,
    [id, id, `${id}の本文`, saved, createdAt, createdAt],
  );
}
const read = (db: TestDb, id: string) =>
  db.runAsync("UPDATE books SET char_offset = char_offset + 100, updated_at = ? WHERE id = ?", [
    now(),
    id,
  ]);
const library = (db: TestDb) => ids(db, "books", "saved = 1 AND deleted_at IS NULL");

describe("removing a saved book", () => {
  it("removes it on the other device too", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await addBook(a, "book", 1);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    expect(await library(b)).toEqual(["book"]);

    await setBookSaved(a, "book", 0);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    expect(await library(b)).toEqual([]);

    // And saving it again on that one brings it back to both.
    await setBookSaved(b, "book", 1);
    await syncOk(b, cloud);
    await syncOk(a, cloud);
    expect(await library(a)).toEqual(["book"]);
  });

  it("holds after it is deleted and the other device goes on reading", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await addBook(a, "book", 1);
    await syncOk(a, cloud);
    await syncOk(b, cloud);

    await setBookSaved(a, "book", 0);
    pass(1);
    await softDelete(a, "books", "id = ?", ["book"]);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    expect(await ids(b, "books", "deleted_at IS NULL")).toEqual([]);
    await read(b, "book");
    await syncOk(b, cloud);
    await syncOk(a, cloud);
    expect(await ids(a, "books", "deleted_at IS NULL")).toEqual([]);
  });

  it("is sent even if the library screen makes room first", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await addBook(a, "book", 1, OLD);
    await syncOk(a, cloud);
    await syncOk(b, cloud);

    await setBookSaved(a, "book", 0);
    for (let i = 0; i < 10; i++) await addBook(a, `preview${i}`, 0);
    await capUnsaved(a, "books");
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    expect(await library(b)).toEqual([]);

    // Once it has been sent, it is an old unsaved book like any other.
    await capUnsaved(a, "books");
    expect(await ids(a, "books", "id = 'book'")).toEqual([]);
  });

  it("gives a device that never had it the text as well", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await addBook(a, "book", 1);
    await syncOk(a, cloud);
    await setBookSaved(a, "book", 0);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    expect(await b.getFirstAsync("SELECT saved, raw_content FROM books")).toEqual({
      saved: 0,
      raw_content: "bookの本文",
    });
  });

  it("lets the other device delete it for both", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await addBook(a, "book", 1);
    await syncOk(a, cloud);
    await setBookSaved(a, "book", 0);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    await softDelete(b, "books", "id = ?", ["book"]);
    await syncOk(b, cloud);
    await syncOk(a, cloud);
    for (const db of [a, cloud]) expect(await ids(db, "books", "deleted_at IS NULL")).toEqual([]);
  });

  it("lets the other device delete it even if the check before that sync fails", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await addBook(a, "book", 1);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    await setBookSaved(a, "book", 0);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    await softDelete(b, "books", "id = ?", ["book"]);
    await oldSyncOk(b, cloud);
    expect(await ids(cloud, "books", "deleted_at IS NULL")).toEqual([]);
  });

  // A first upload that failed, or "use this device's copy", leaves no push cursor.
  it("is sent when nothing says this device has uploaded", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await addBook(a, "book", 1, OLD);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    await b.runAsync("DELETE FROM sync_meta WHERE key = 'last_pushed_at'");
    await setBookSaved(b, "book", 0);
    for (let i = 0; i < 10; i++) await addBook(b, `preview${i}`, 0);
    await capUnsaved(b, "books");
    await syncOk(b, cloud);
    await syncOk(a, cloud);
    expect(await library(a)).toEqual([]);
  });

  it("sends the text of a book saved and removed between two syncs", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await syncOk(a, cloud);
    await addBook(a, "book", 1);
    await setBookSaved(a, "book", 0);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    expect(await ids(b, "books", "raw_content = 'bookの本文'")).toEqual(["book"]);
  });
});

it("a book that was only previewed stays on its device", async () => {
  const [a, cloud] = [device(), device()];
  await syncOk(a, cloud);
  await addBook(a, "preview", 0);
  pass(1);
  await read(a, "preview");
  await setBookSaved(a, "preview", 0);
  await syncOk(a, cloud);
  expect(await ids(cloud, "books")).toEqual([]);
});

describe("the starter book", () => {
  const place = (db: TestDb) =>
    db.getFirstAsync("SELECT char_offset FROM books WHERE id = ?", [STARTER]);

  it("keeps its place when a new device opens Reader before its first sync", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await seedDefaultBookIfNeeded(a);
    pass(1);
    await read(a, STARTER);
    await syncOk(a, cloud);

    await seedDefaultBookIfNeeded(b);
    await syncOk(b, cloud);
    await syncOk(a, cloud);
    for (const db of [a, b, cloud]) expect(await place(db)).toEqual({ char_offset: 100 });

    pass(1);
    await read(b, STARTER);
    await syncOk(b, cloud);
    await syncOk(a, cloud);
    expect(await place(a)).toEqual({ char_offset: 200 });
  });
});

describe("cards of a marked-for-review session", () => {
  it("stay on their device after the session's list is cleaned up", async () => {
    const [a, cloud] = [device(), device()];
    await a.runAsync(
      `INSERT INTO lists (id, name, created_at, updated_at) VALUES ('_marked_1', 'Marked', ?, ?)`,
      [now(), now()],
    );
    await a.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('c', 1, '_marked_1', ?, 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
      [now(), now(), now()],
    );
    // What both user providers do at start with one older than a day.
    await a.runAsync("DELETE FROM lists WHERE id LIKE '_marked_%'");
    expect(await a.getFirstAsync("SELECT list_id FROM srs_cards")).toEqual({ list_id: null });

    await syncOk(a, cloud);
    expect(await ids(cloud, "srs_cards")).toEqual([]);
  });
});

/** What the app does at the first sync after the update. */
async function updateAndSync(db: TestDb, cloud: TestDb) {
  pass(1);
  // That build knew nothing of comparing.
  await db.runAsync("DELETE FROM sync_meta WHERE key LIKE 'compared%'");
  await queueUnsentChanges(db, cloudFor(cloud));
  await syncOk(db, cloud);
}

describe("what an earlier build left unsent", () => {
  it("practice sessions reach the server, and only once", async () => {
    const [a, cloud] = [device(), device()];
    await syncOk(a, cloud);
    for (let i = 0; i < 501; i++) {
      await a.runAsync(
        `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at,
           duration_ms, total_items, correct_count) VALUES (?, 's', NULL, 'voice', ?, 60000, 3, 2)`,
        [`s${i}`, OLD],
      );
    }
    const all = "SELECT * FROM practice_sessions ORDER BY id";
    await updateAndSync(a, cloud);
    expect(await cloud.getAllAsync(all)).toEqual(await a.getAllAsync(all));

    await cloud.runAsync("DELETE FROM practice_sessions");
    await updateAndSync(a, cloud);
    expect(await cloud.getAllAsync(all)).toEqual([]);
  });

  /** As the import used to leave it, on a device that has synced its list. */
  async function importedByOldBuild(a: TestDb, cloud: TestDb) {
    await syncOk(a, cloud);
    const listId = await importListToDb(a, await studiedList(), true);
    await a.runAsync("UPDATE srs_cards SET updated_at = ?", [OLD]);
    await syncOk(a, cloud);
    expect(await ids(cloud, "srs_cards")).toEqual([]);
    return listId;
  }

  it("imported cards reach the other devices", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await importedByOldBuild(a, cloud);
    await syncOk(b, cloud);
    await updateAndSync(a, cloud);
    await updateAndSync(b, cloud);
    expect(await ids(b, "srs_cards", "reps = 7")).toEqual(await ids(a, "srs_cards"));
  });

  it("imported cards do not replace those another device has made since", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    const listId = await importedByOldBuild(a, cloud);
    await syncOk(b, cloud);
    await b.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('b1', 1, ?, ?, 0, 0, 0, 0, 1, 0, 0, ?, ?)`,
      [listId, now(), now(), now()],
    );
    await syncOk(b, cloud);
    await updateAndSync(a, cloud);
    expect(
      await cloud.getAllAsync("SELECT entry_id, reps FROM srs_cards ORDER BY entry_id, reps"),
    ).toEqual([
      { entry_id: 1, reps: 1 },
      { entry_id: 1, reps: 7 },
      { entry_id: 2, reps: 7 },
    ]);
  });

  it("cards made for words nobody has studied stay where they are", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await importedByOldBuild(a, cloud);
    const untouched = "1970-01-01T00:00:00.000Z";
    await a.runAsync(
      "UPDATE srs_cards SET state = 0, simple_stage = NULL, updated_at = ? WHERE entry_id = 1",
      [untouched],
    );
    await updateAndSync(a, cloud);
    // Another device's news makes it compare once more.
    await b.runAsync(
      "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('水', 'm', ?)",
      [now()],
    );
    await syncOk(b, cloud);
    await syncOk(a, cloud);
    expect(await a.getAllAsync("SELECT updated_at FROM srs_cards WHERE entry_id = 1")).toEqual([
      { updated_at: untouched },
    ]);
    expect(await cloud.getAllAsync("SELECT entry_id FROM srs_cards")).toEqual([{ entry_id: 2 }]);
  });

  it("an imported card already on the server is not dated over a newer review", async () => {
    const [a, cloud] = [device(), device()];
    await importListToDb(a, await studiedList(), true);
    await a.runAsync("UPDATE srs_cards SET updated_at = ?", [OLD]);
    await syncOk(a, cloud);
    await cloud.runAsync("UPDATE srs_cards SET reps = 8, updated_at = ?", [now()]);
    await updateAndSync(a, cloud);
    expect(await ids(cloud, "srs_cards", "reps = 8")).toHaveLength(2);
  });

  async function removedByOldBuild(a: TestDb, b: TestDb, cloud: TestDb) {
    for (const id of ["removed", "deleted", "reread"]) await addBook(a, id, 1);
    await syncOk(a, cloud);
    await syncOk(b, cloud);
    await a.runAsync("UPDATE books SET saved = 0, updated_at = ?", [now()]);
    await softDelete(a, "books", "id = 'deleted'", []);
    await addBook(a, "preview", 0);
    await oldSyncOk(a, cloud);
    expect(await library(cloud)).toEqual(["deleted", "removed", "reread"].sort());
  }

  it("removed books leave the other devices, but not one read there since", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await removedByOldBuild(a, b, cloud);
    await read(b, "reread");
    await syncOk(b, cloud);

    await updateAndSync(a, cloud);
    await updateAndSync(b, cloud);
    for (const db of [a, b, cloud]) expect(await library(db)).toEqual(["reread"]);
    expect(await ids(cloud, "books")).not.toContain("preview");
  });

  it("a book deleted after another device had removed it is deleted there too", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await addBook(a, "book", 1);
    await syncOk(a, cloud);
    await oldSyncOk(b, cloud);
    await setBookSaved(a, "book", 0);
    await syncOk(a, cloud);
    await oldSyncOk(b, cloud);
    await softDelete(b, "books", "id = ?", ["book"]);
    await oldSyncOk(b, cloud);
    expect(await ids(cloud, "books", "deleted_at IS NULL")).toEqual(["book"]);

    await updateAndSync(b, cloud);
    await syncOk(a, cloud);
    expect(await ids(a, "books", "deleted_at IS NULL")).toEqual([]);
  });

  it("removed books are found after this device's copy was chosen", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await removedByOldBuild(a, b, cloud);
    await a.runAsync("DELETE FROM sync_meta WHERE key = 'last_pushed_at'");
    await updateAndSync(a, cloud);
    expect(await library(cloud)).toEqual([]);
  });

  it("a starter book nobody has opened does not reset the place in it", async () => {
    const [a, b, cloud] = [device(), device(), device()];
    await seedDefaultBookIfNeeded(a);
    await read(a, STARTER);
    await syncOk(a, cloud);
    await seedDefaultBookIfNeeded(b);
    await b.runAsync("UPDATE books SET created_at = ?, updated_at = ?", [now(), now()]);

    await updateAndSync(b, cloud);
    for (const db of [b, cloud]) {
      expect(await db.getFirstAsync("SELECT char_offset FROM books")).toEqual({ char_offset: 100 });
    }
  });
});

it("does not take a failed read, for which native gives no row, for nothing refused", async () => {
  const failing = { getFirstAsync: async () => null } as any;
  await expect(hasRefusedChanges(failing)).rejects.toThrow("could not be read");
});

describe("hasUnsentChanges", () => {
  it("is false for a new device with only the starter book, and once all is sent", async () => {
    const [db, cloud] = [device(), device()];
    await seedDefaultBookIfNeeded(db);
    await queueUnsentChanges(db, cloudFor(cloud));
    expect(await hasUnsentChanges(db)).toBe(false);

    await importListToDb(db, await studiedList(), false);
    expect(await hasUnsentChanges(db)).toBe(true);
    pass(1);
    expect((await sync(db, cloudFor(cloud), { userId: "me" })).ok).toBe(true);
    expect(await hasUnsentChanges(db)).toBe(false);
  });

  it("is true while a sync that failed on a book's text has not been made good", async () => {
    const [db, cloud] = [device(), device()];
    await db.runAsync(
      "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES ('b', 'B', 'text', ?, ?)",
      [now(), now()],
    );
    pass(1);
    const turso = cloudFor(cloud);
    await queueUnsentChanges(db, turso);
    const execute = turso.execute;
    turso.execute = (async (stmt: any) => {
      if (/SET raw_content/.test(stmt.sql)) throw new Error("Failed to fetch");
      return execute(stmt);
    }) as any;
    expect((await sync(db, turso, { userId: "me" })).ok).toBe(false);
    expect(await hasUnsentChanges(db)).toBe(true);

    turso.execute = execute;
    pass(1);
    expect((await sync(db, turso, { userId: "me" })).ok).toBe(true);
    expect(await hasUnsentChanges(db)).toBe(false);
  });

  it("is true until what an earlier build left unsent has been queued", async () => {
    const [db, cloud] = [device(), device()];
    const turso = cloudFor(cloud);
    expect((await sync(db, turso, { userId: "me" })).ok).toBe(true);
    expect(await hasUnsentChanges(db)).toBe(true);
    await queueUnsentChanges(db, turso);
    expect(await hasUnsentChanges(db)).toBe(false);
    await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
    expect(await hasUnsentChanges(db)).toBe(true);
  });

  it("is true while the server refuses a row", async () => {
    const db = device();
    for (const [refused, unsent] of [
      [["push lists l 2026"], true],
      [["pull lists l 2026"], false],
      [[], false],
    ] as const) {
      await setSyncMeta(db, REFUSED_KEY, JSON.stringify(refused));
      expect(await hasUnsentChanges(db)).toBe(unsent);
    }
  });
});

describe("whether an account needs a database in the cloud", () => {
  const fresh = async () => {
    const db = device();
    await seedDefaultBookIfNeeded(db);
    await db.runAsync(
      "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, 'JLPT N5', 1, ?, ?)",
      [makeDefaultListId("JLPT N5"), now(), now()],
    );
    return db;
  };

  it("is not so with what the app made by itself", async () => {
    expect(await needsCloud(await fresh())).toBe(false);
  });

  it.each<[string, string]>([
    [
      "a list",
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'mine', :at, :at)",
    ],
    [
      "an answer in a built-in list",
      `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('c', '${makeDefaultListId("JLPT N5")}', 1, :at, 3, 5, 1, 3, 4, 1, 2, :at, :at)`,
    ],
    ["the place in a built-in list", "UPDATE lists SET study_position = 5, updated_at = :at"],
    [
      "the starter book, once it is read",
      "UPDATE books SET char_offset = 9, updated_at = '2026-03-02T00:00:00.000Z'",
    ],
    [
      "a story",
      "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('猫', 'x', :at)",
    ],
  ])("is so with %s", async (_, sql) => {
    const db = await fresh();
    pass(60);
    await db.runAsync(sql.replaceAll(":at", `'${now()}'`));
    expect(await needsCloud(db)).toBe(true);
  });

  it("is so with a sync in the past, though all of it was sent", async () => {
    const db = await fresh();
    await sync(db, cloudFor(device()), { userId: "ann" });
    await queueUnsentChanges(db, cloudFor(device()));
    pass(60);
    expect(await hasUnsentChanges(db)).toBe(false);
    expect(await needsCloud(db)).toBe(true);
  });

  const N5 = makeDefaultListId("JLPT N5");
  /** What a first sync sends, whatever its date: older builds gave some rows none, or that of 1970. */
  it.each([
    [
      "a studied card in a built-in list",
      `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('c', '${N5}', 1, :at, 3, 5, 1, 3, 4, 1, 2, :at, :at)`,
    ],
    [
      "a reading chosen in a book",
      `INSERT INTO furigana_pins (id, book_id, surface, reading, created_at, updated_at)
       VALUES ('p', '${STARTER}', '猫', 'ねこ', :at, :at)`,
    ],
    [
      "a practice session",
      `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at,
         duration_ms, total_items, correct_count)
       VALUES ('s', 's', '${N5}', 'flashcard', :at, 1, 1, 1)`,
    ],
  ])("is so with %s of 1970", async (_, sql) => {
    const db = await fresh();
    await db.runAsync(sql.replaceAll(":at", "'1970-01-01T00:00:00.000Z'"));
    expect(await needsCloud(db)).toBe(true);
    expect(await sync(db, cloudFor(device()), { userId: "ann" })).toMatchObject({
      ok: true,
      pushed: 1,
    });
  });

  it("is not so with what never leaves the device", async () => {
    const db = await fresh();
    pass(60);
    await db.runAsync(
      "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES ('m', 1, ?, ?)",
      [N5, now()],
    );
    await db.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('_smart_1', 'due', ?, ?)",
      [now(), now()],
    );
    expect(await needsCloud(db)).toBe(false);
  });
});
