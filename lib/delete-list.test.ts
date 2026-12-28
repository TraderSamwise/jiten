import { expect, it } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import { createTestDb } from "@/test/test-db";
import { deleteList } from "./delete-list";
import { noteKey } from "./study-place";

const AT = "2026-03-10T10:00:00.000Z";

async function makeLists() {
  const db = createTestDb();
  for (const list of ["gone", "kept"]) {
    await db.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, 'List', ?, ?)",
      [list, AT, AT],
    );
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at) VALUES (?, ?, 1, ?, ?)",
      [`entry-${list}`, list, AT, AT],
    );
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES (?, 1, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
      [`card-${list}`, list, AT, AT, AT],
    );
    await db.runAsync("INSERT INTO app_flags (key, value) VALUES (?, '{}')", [noteKey(list)]);
  }
  return db;
}

const left = async (db: WrappedUserDb) =>
  (
    await db.getAllAsync<{ id: string }>(
      `SELECT id FROM lists WHERE deleted_at IS NULL
       UNION ALL SELECT id FROM list_entries WHERE deleted_at IS NULL
       UNION ALL SELECT id FROM srs_cards WHERE deleted_at IS NULL
       UNION ALL SELECT key FROM app_flags WHERE key LIKE 'study_place:%'
       ORDER BY 1`,
    )
  ).map((row) => row.id);

it("deletes a list with its words, cards and place", async () => {
  const db = await makeLists();
  await deleteList(db, "gone");
  expect(await left(db)).toEqual(["card-kept", "entry-kept", "kept", "study_place:kept"]);
});

it("deletes all of it or nothing, wherever it is cut off", async () => {
  let cuts = 0;
  for (let done = false; !done; cuts++) {
    const db = await makeLists();
    const before = await left(db);
    let writes = 0;
    const cutOff: WrappedUserDb = {
      ...db,
      alone: (work) => work(cutOff),
      runAsync: async (sql, params) => {
        if (writes++ >= cuts) throw new Error("Cut off");
        return db.runAsync(sql, params);
      },
    };
    done = await deleteList(cutOff, "gone").then(
      () => true,
      () => false,
    );
    // What SQLite does the next time the file is opened.
    if (!done && writes > 1) await db.runAsync("ROLLBACK").catch(() => {});
    expect(await left(db)).toHaveLength(done ? 4 : before.length);
  }
  expect(cuts).toBeGreaterThan(5);
});
