/** Large and small writes of the app, for `db/journal-cuts.test.ts`. */
import { connect, createSyncServer } from "@/test/sync-server";
import { createTestDb } from "@/test/test-db";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";
import type { WrappedUserDb } from "@/db/user-db";
import { sync } from "@/db/sync-engine";
import { attemptBackup, importBackup } from "@/lib/data-backup";
import { importListToDb } from "@/lib/list-transfer";

const iso = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();
const later = () => new Date(Date.now() + 60_000).toISOString();
const hex = (seed: number) => {
  let x = seed * 2654435761;
  let out = "";
  while (out.length < 24)
    out += ((x = Math.imul(x ^ (x >>> 13), 1597334677) >>> 0) + 1).toString(36);
  return out.slice(0, 24);
};
export const cardId = (i: number) => `c${i}-${hex(i + 7)}`;

async function together(db: WrappedUserDb, work: () => Promise<void>) {
  await db.runAsync("BEGIN");
  await work();
  await db.runAsync("COMMIT");
}

async function addCards(db: WrappedUserDb, from: number, to: number, at: string) {
  for (let i = from; i < to; i++) {
    const list = `list-${i % 10}`;
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      [`e${i}-${hex(i)}`, list, 1000000 + i, at, i, at],
    );
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review, front_mode, back_mode, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        cardId(i),
        1000000 + i,
        list,
        at,
        3.1 + (i % 50),
        5.2,
        3,
        9,
        4,
        1,
        2,
        at,
        "kanji",
        "english",
        at,
        at,
      ],
    );
  }
}

async function addLogs(db: WrappedUserDb, cards: number, count: number) {
  for (let i = 0; i < count; i++)
    await db.runAsync(
      `INSERT INTO review_logs (id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [`r${i}-${hex(i + 99)}`, cardId((i * 7) % cards), 3, 2, iso(i), 3.3, 5.1, 2, 7, iso(i)],
    );
}

export async function migrate(exec: (sql: string) => Promise<unknown>) {
  for (const sql of USER_DB_MIGRATIONS) {
    try {
      await exec(sql);
    } catch (err) {
      if (!String(err).includes("duplicate column")) throw err;
    }
  }
  await exec(`PRAGMA user_version = ${USER_DB_MIGRATIONS.length}`);
}

export async function fill(db: WrappedUserDb, cards: number, logs = cards * 3) {
  await together(db, async () => {
    for (let i = 0; i < 10; i++)
      await db.runAsync(
        "INSERT INTO lists (id, name, configured, created_at, updated_at) VALUES (?, ?, 1, ?, ?)",
        [`list-${i}`, `List ${i}`, iso(0), iso(0)],
      );
    await addCards(db, 0, cards, iso(1));
    await addLogs(db, cards, logs);
    for (let i = 0; i < 3; i++)
      await db.runAsync(
        "INSERT INTO books (id, title, source, raw_content, saved, created_at, updated_at) VALUES (?, ?, 'file', ?, 1, ?, ?)",
        [`book-${i}`, `Book ${i}`, "吾輩は猫である。名前はまだ無い。".repeat(4000), iso(0), iso(0)],
      );
  });
}

/** The two statements of `rateSrsCard` in app/(tabs)/lists/study.tsx. */
export async function review(db: WrappedUserDb, card: number, n: number) {
  const now = iso(500_000 + n);
  await db.runAsync(
    `UPDATE srs_cards SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?, reps = ?, lapses = ?, state = ?, last_review = ?, learning_steps = ?, updated_at = ? WHERE id = ?`,
    [now, 9.9, 4.4, 1, 12, 5, 1, 2, now, 0, now, cardId(card)],
  );
  await db.runAsync(
    `INSERT OR IGNORE INTO review_logs (id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [`n${n}-${hex(n + 5000)}`, cardId(card), 3, 2, now, 3.3, 5.1, 2, 7, now],
  );
}

export interface Workload {
  /** Makes the state before what is measured or cut off. */
  before: (db: WrappedUserDb) => Promise<void>;
  run: (db: WrappedUserDb) => Promise<unknown>;
}

const must = async (syncing: ReturnType<typeof sync>) => {
  const outcome = await syncing;
  if (!outcome.ok) throw new Error(outcome.error);
};

/** `size` is the number of cards already there, and of those that arrive. */
export function workloads(size: number): Record<string, Workload> {
  const server = createSyncServer();
  const other = createTestDb();
  const loads: Record<string, Workload> = {
    review: {
      before: (db) => fill(db, size),
      run: async (db) => {
        for (let n = 0; n < 15; n++) await review(db, (n * 611) % size, n);
      },
    },
    sync: {
      before: async (db) => {
        await fill(db, size);
        await fill(other, size);
        await must(sync(other, connect(server)));
        await must(sync(db, connect(server)));
        // Another device studies half of the cards and adds as many new ones.
        await together(other, async () => {
          for (let n = 0; n < size / 2; n++) await review(other, n * 2, n);
          await other.runAsync(
            "UPDATE srs_cards SET updated_at = ? WHERE id IN (SELECT card_id FROM review_logs WHERE id LIKE 'n%')",
            [later()],
          );
          await other.runAsync("UPDATE review_logs SET reviewed_at = ? WHERE id LIKE 'n%'", [
            later(),
          ]);
          await addCards(other, size, size * 2, later());
        });
        await must(sync(other, connect(server)));
      },
      run: (db) => must(sync(db, connect(server))),
    },
    "first sync": {
      before: async () => {
        await fill(other, size);
        await must(sync(other, connect(server)));
      },
      run: (db) => must(sync(db, connect(server))),
    },
    restore: {
      before: async (db) => {
        await fill(db, size, size);
        await fill(other, size, size);
        await together(other, async () => {
          await other.runAsync("UPDATE srs_cards SET updated_at = ?, reps = 9", [iso(900_000)]);
          await addCards(other, size, size * 2, iso(900_000));
        });
      },
      run: async (db) => {
        const backup = await attemptBackup(other);
        const { failed } = await importBackup(db, JSON.stringify({ version: 1, ...backup }));
        if (failed.length > 0) throw new Error(JSON.stringify(failed));
      },
    },
    // Not what the app does today: the same restore as one transaction.
    "restore together": {
      before: (db) => loads.restore.before(db),
      run: (db) => together(db, async () => void (await loads.restore.run(db))),
    },
    "list import": {
      before: (db) => fill(db, size),
      run: (db) => {
        const ids = Array.from({ length: size }, (_, i) => 5_000_000 + i);
        const file = {
          format: "jiten-list-v2",
          exportedAt: iso(0),
          list: {
            name: "Imported",
            description: null,
            flashcardMode: "simple_srs",
            frontFaces: ["kanji"],
            backFaces: ["english"],
            autoPlayAudio: false,
          },
          entries: ids.map((entryId, i) => ({ entryId, addedAt: iso(i) })),
          simpleSrsData: {
            studyPosition: 0,
            cards: ids.map((entryId) => ({ entryId, stage: 1, n: 2, interval: 3 })),
          },
        };
        return importListToDb(db, file as Parameters<typeof importListToDb>[1], true);
      },
    },
    "book text": {
      before: (db) => fill(db, size),
      run: (db) =>
        db.runAsync(
          "INSERT INTO books (id, title, source, raw_content, saved, created_at, updated_at) VALUES ('new', 'New', 'file', ?, 1, ?, ?)",
          ["山道を登りながら、こう考えた。智に働けば角が立つ。".repeat(12_000), iso(0), iso(0)],
        ),
    },
  };
  return loads;
}
