import type { WrappedUserDb } from "@/db/user-db";
import { LIST_POSITION_RANK } from "@/db/user-migrations";
import { resetSyncCursors } from "@/db/sync-helpers";

export interface BackupResult {
  tables: Record<string, any[]>;
  succeeded: string[];
  failed: string[];
}

export interface ImportResult {
  succeeded: string[];
  failed: { table: string; error: string }[];
  skipped: string[];
  totalRows: number;
  /** Rows left alone because this device holds the same or a newer version. */
  keptRows: number;
}

/** What `failed` calls a book whose row was read but whose text was not. */
export const BOOK_TEXT = "book text";

export const BACKUP_TABLES: {
  name: string;
  query: string;
}[] = [
  {
    name: "lists",
    query:
      "SELECT id, name, description, flashcard_mode, front_faces, back_faces, study_position, configured, auto_play_audio, confusion_detection, voice_mode, typing_mode, disable_flip_animation, disable_swipe_animation, is_default, learning_steps, relearning_steps, mnemonic_cloze, new_per_session, created_at, updated_at, deleted_at FROM lists",
  },
  {
    name: "list_entries",
    query:
      "SELECT id, list_id, entry_id, kanji_literal, added_at, position, updated_at, deleted_at FROM list_entries",
  },
  {
    name: "srs_cards",
    query:
      "SELECT id, entry_id, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review, front_mode, back_mode, simple_stage, simple_n, simple_interval, simple_relearning, simple_run, last_confusion_check, kanji_literal, learning_steps, created_at, updated_at, deleted_at FROM srs_cards",
  },
  {
    name: "review_logs",
    query:
      "SELECT id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at FROM review_logs",
  },
  {
    name: "practice_events",
    query:
      "SELECT id, entry_id, kanji_literal, list_id, practice_mode, correct, response_ms, typed_answer, reviewed_at, session_id, assisted FROM practice_events",
  },
  {
    name: "confusion_pairs",
    query:
      "SELECT id, entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b, confusion_type, confusion_count, last_confused_at, created_at, updated_at, deleted_at FROM confusion_pairs",
  },
  {
    name: "confusion_events",
    query:
      "SELECT id, entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b, confusion_type, list_id, practice_mode, confused_at FROM confusion_events",
  },
  {
    name: "books",
    // `raw_content` is read separately, one book at a time — see attachBookText.
    query:
      "SELECT id, title, author, aozora_id, source, source_id, source_url, image_url, scroll_position, char_offset, total_chars, font_size, last_read_at, is_default, saved, read_complete, created_at, updated_at, deleted_at FROM books",
  },
  {
    name: "furigana_pins",
    query:
      "SELECT id, book_id, surface, reading, created_at, updated_at, deleted_at FROM furigana_pins",
  },
  {
    name: "user_kanji_notes",
    // `updated_at` or a restored mnemonic is invisible to the push, which
    // selects `WHERE updated_at > ?`.
    query: "SELECT literal, mnemonic, keyword, updated_at, deleted_at FROM user_kanji_notes",
  },
  {
    name: "practice_sessions",
    query:
      "SELECT id, session_id, list_id, practice_mode, started_at, duration_ms, total_items, correct_count FROM practice_sessions",
  },
  {
    name: "game_scores",
    query:
      "SELECT id, list_id, game_type, game_mode, speed_preset, score, matches_made, triples_made, max_combo, accuracy, duration_ms, played_at FROM game_scores",
  },
  {
    name: "course_progress",
    query:
      "SELECT id, course, unit, node, crown, first_seen_at, cracked_at, updated_at, deleted_at FROM course_progress",
  },
  {
    name: "review_marks",
    query: "SELECT id, entry_id, kanji_literal, list_id, marked_at FROM review_marks",
  },
];

// Column names for each table — used for INSERT during import
/**
 * Where a table in `IMPORT_ORDER` has a primary key that is not `id`. A wrong
 * name makes `ON CONFLICT(pk)` throw, so this list is checked against the
 * schema by `lib/data-backup.test.ts`.
 */
/**
 * Columns a restore must supply if the backup did not, because the schema makes
 * them NOT NULL with no default. Checked against `PRAGMA table_info` by
 * `lib/data-backup.test.ts`.
 */
const REQUIRED_TIMESTAMPS: Record<string, string[]> = {
  user_kanji_notes: ["updated_at"],
};

/**
 * When a restore stands in for a timestamp a backup never had. One past the
 * epoch: a first sync pushes `updated_at > epoch`, so the epoch never uploads.
 */
const RESTORE_TIMESTAMP = new Date(1).toISOString();

/** Unique indexes besides the primary key: two ids can name the same thing. */
const UNIQUE_KEYS: Record<string, string[]> = {
  confusion_pairs: [
    "entry_id_a",
    "kanji_literal_a",
    "entry_id_b",
    "kanji_literal_b",
    "confusion_type",
  ],
};

export const PRIMARY_KEYS: Record<string, string> = {
  user_kanji_notes: "literal",
};

export const TABLE_COLUMNS: Record<string, string[]> = {
  lists: [
    "id",
    "name",
    "description",
    "flashcard_mode",
    "front_faces",
    "back_faces",
    "study_position",
    "configured",
    "auto_play_audio",
    "confusion_detection",
    "voice_mode",
    "typing_mode",
    "disable_flip_animation",
    "disable_swipe_animation",
    "is_default",
    "learning_steps",
    "relearning_steps",
    "mnemonic_cloze",
    "new_per_session",
    "created_at",
    "updated_at",
    "deleted_at",
  ],
  list_entries: [
    "id",
    "list_id",
    "entry_id",
    "kanji_literal",
    "added_at",
    "position",
    "updated_at",
    "deleted_at",
  ],
  srs_cards: [
    "id",
    "entry_id",
    "list_id",
    "due",
    "stability",
    "difficulty",
    "elapsed_days",
    "scheduled_days",
    "reps",
    "lapses",
    "state",
    "last_review",
    "front_mode",
    "back_mode",
    "simple_stage",
    "simple_n",
    "simple_interval",
    "simple_relearning",
    "simple_run",
    "last_confusion_check",
    "kanji_literal",
    "learning_steps",
    "created_at",
    "updated_at",
    "deleted_at",
  ],
  review_logs: [
    "id",
    "card_id",
    "rating",
    "state",
    "due",
    "stability",
    "difficulty",
    "elapsed_days",
    "scheduled_days",
    "reviewed_at",
  ],
  practice_events: [
    "id",
    "entry_id",
    "kanji_literal",
    "list_id",
    "practice_mode",
    "correct",
    "response_ms",
    "typed_answer",
    "reviewed_at",
    "session_id",
    "assisted",
  ],
  confusion_pairs: [
    "id",
    "entry_id_a",
    "kanji_literal_a",
    "entry_id_b",
    "kanji_literal_b",
    "confusion_type",
    "confusion_count",
    "last_confused_at",
    "created_at",
    "updated_at",
    "deleted_at",
  ],
  confusion_events: [
    "id",
    "entry_id_a",
    "kanji_literal_a",
    "entry_id_b",
    "kanji_literal_b",
    "confusion_type",
    "list_id",
    "practice_mode",
    "confused_at",
  ],
  books: [
    "id",
    "title",
    "author",
    "aozora_id",
    "source",
    "source_id",
    "source_url",
    "image_url",
    "raw_content",
    "scroll_position",
    "char_offset",
    "total_chars",
    "font_size",
    "last_read_at",
    "is_default",
    "saved",
    "read_complete",
    "created_at",
    "updated_at",
    "deleted_at",
  ],
  furigana_pins: ["id", "book_id", "surface", "reading", "created_at", "updated_at", "deleted_at"],
  user_kanji_notes: ["literal", "mnemonic", "keyword", "updated_at", "deleted_at"],
  practice_sessions: [
    "id",
    "session_id",
    "list_id",
    "practice_mode",
    "started_at",
    "duration_ms",
    "total_items",
    "correct_count",
  ],
  game_scores: [
    "id",
    "list_id",
    "game_type",
    "game_mode",
    "speed_preset",
    "score",
    "matches_made",
    "triples_made",
    "max_combo",
    "accuracy",
    "duration_ms",
    "played_at",
  ],
  course_progress: [
    "id",
    "course",
    "unit",
    "node",
    "crown",
    "first_seen_at",
    "cracked_at",
    "updated_at",
    "deleted_at",
  ],
  review_marks: ["id", "entry_id", "kanji_literal", "list_id", "marked_at"],
};

// Import order matters for FK constraints
export const IMPORT_ORDER = [
  "lists",
  "list_entries",
  "srs_cards",
  "review_logs",
  "practice_events",
  "confusion_pairs",
  "confusion_events",
  "books",
  "furigana_pins",
  "user_kanji_notes",
  "practice_sessions",
  "game_scores",
  "course_progress",
  "review_marks",
];

/** The columns a table actually has, or null if it cannot be read at all. */
export async function existingColumns(
  db: WrappedUserDb,
  tableName: string,
): Promise<Set<string> | null> {
  try {
    const rows = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${tableName})`);
    if (!rows.length) return null;
    return new Set(rows.map((row) => row.name));
  } catch {
    return null;
  }
}

/**
 * Add each live book's text to its row. One query per book, apart from the
 * table's own: the text is most of the database, so on a damaged one it is the
 * likeliest part to be unreadable, and must not cost the rows or other books.
 */
async function attachBookText(db: WrappedUserDb, books: any[]): Promise<boolean> {
  let complete = true;
  for (const book of books) {
    if (book.deleted_at != null) continue;
    try {
      const row = await db.getFirstAsync<{ raw_content: string | null }>(
        "SELECT raw_content FROM books WHERE id = ?",
        [book.id],
      );
      // Left out rather than written as null, which a restore would copy over
      // a text the other device still has.
      if (row?.raw_content != null) book.raw_content = row.raw_content;
    } catch (err) {
      console.error(`[Recovery] Failed to back up the text of book ${book.id}:`, err);
      complete = false;
    }
  }
  return complete;
}

export async function attemptBackup(db: WrappedUserDb): Promise<BackupResult> {
  const result: BackupResult = { tables: {}, succeeded: [], failed: [] };
  for (const table of BACKUP_TABLES) {
    try {
      const rows = await db.getAllAsync<any>(table.query);
      result.tables[table.name] = rows;
      result.succeeded.push(table.name);
    } catch (err) {
      // This runs on a database that failed to open or migrate, which is
      // exactly when a column the query names may not exist yet. Falling back
      // to the columns the table really has rescues the rows instead of
      // reporting the whole table as lost — a missing `new_per_session` used to
      // cost the user every list, and a missing `simple_relearning` every card.
      //
      // Only for a missing column. A locked, corrupt or absent table must stay
      // a failure: re-selecting fewer columns would report a clean rescue of
      // whatever came back, and the recovery screen would believe it.
      const cols = /no such column/i.test(String(err))
        ? await existingColumns(db, table.name)
        : null;
      const wanted = TABLE_COLUMNS[table.name];
      if (cols && wanted) {
        const usable = wanted.filter((col) => cols.has(col) && col !== "raw_content");
        try {
          const rows = await db.getAllAsync<any>(`SELECT ${usable.join(", ")} FROM ${table.name}`);
          result.tables[table.name] = rows;
          result.succeeded.push(table.name);
          continue;
        } catch (fallbackErr) {
          console.error(`[Recovery] Fallback backup of ${table.name} failed:`, fallbackErr);
        }
      }
      console.error(`[Recovery] Failed to backup ${table.name}:`, err);
      result.failed.push(table.name);
    }
  }
  if (result.tables.books && !(await attachBookText(db, result.tables.books))) {
    result.failed.push(BOOK_TEXT);
  }
  return result;
}

/** What this device holds for a row a backup also has. */
interface LocalVersion {
  updated_at: string | null;
  deleted_at: string | null;
  /** A default this install seeded and nobody has touched; its date means nothing. */
  untouched: number;
}

/** The SELECT list for `LocalVersion`, or null for a table that is append-only. */
function versionColumns(present: Set<string> | null): string | null {
  if (!present?.has("updated_at") || !present.has("deleted_at")) return null;
  const untouched = present.has("is_default") ? "is_default = 1 AND updated_at = created_at" : "0";
  return `updated_at, deleted_at, ${untouched} AS untouched`;
}

const shift = (iso: string, ms: number) => {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso : new Date(time + ms).toISOString();
};

/**
 * The row to write for a backed-up `row`, or null to leave this device's alone.
 *
 * The newest version wins, as in sync, except that a row live in the backup and
 * deleted here since comes back: that is what a restore is for. It is stamped
 * now, or the cloud's copy of the deletion would outrank it.
 */
function resolveRow(row: any, local: LocalVersion | undefined, now: string): any | null {
  // Backups from before `deleted_at` was exported cannot say which of their rows
  // were already deleted.
  const unmarked = row.deleted_at === undefined;
  const theirs: string = row.updated_at ?? "";
  const ours = local && !local.untouched ? (local.updated_at ?? "") : "";

  if (local) {
    // The same version, so this device knows what the backup could not say.
    if (unmarked && local.updated_at === row.updated_at) return null;
    if (ours >= theirs && local.deleted_at != null && row.deleted_at == null) {
      const updatedAt = ours >= now ? shift(ours, 1) : now;
      return { ...row, deleted_at: null, updated_at: updatedAt };
    }
    if (ours > theirs) return null;
  }
  // A millisecond older than it says, so that the cloud's copy of this same
  // version, which does know whether it was deleted, wins the next sync.
  return unmarked && row.updated_at
    ? { ...row, deleted_at: null, updated_at: shift(row.updated_at, -1) }
    : row;
}

export async function importBackup(
  db: WrappedUserDb,
  jsonString: string,
  onProgress?: (percent: number, label: string) => void,
): Promise<ImportResult> {
  const data = JSON.parse(jsonString);

  if (!data.version || !data.tables) {
    throw new Error("Invalid backup file format");
  }

  // Count total rows across all tables for progress tracking
  let totalRowCount = 0;
  for (const tableName of IMPORT_ORDER) {
    const rows = data.tables[tableName];
    if (rows?.length) totalRowCount += rows.length;
  }

  const result: ImportResult = {
    succeeded: [],
    failed: [],
    skipped: [],
    totalRows: 0,
    keptRows: 0,
  };
  let processedRows = 0;
  const now = new Date().toISOString();

  for (const tableName of IMPORT_ORDER) {
    const rows = data.tables[tableName];
    if (!rows || rows.length === 0) {
      result.skipped.push(tableName);
      continue;
    }

    const allowed = TABLE_COLUMNS[tableName];
    if (!allowed) {
      result.skipped.push(tableName);
      continue;
    }

    // Only the columns this database actually has. A backup written by a newer
    // build names columns an older one lacks, and SQLite rejects the whole
    // statement for an unknown column — so one added column used to cost every
    // list and every flashcard in the restore, not just that column.
    const present = await existingColumns(db, tableName);
    const cols = present ? allowed.filter((col) => present.has(col)) : allowed;
    if (!cols.length) {
      result.skipped.push(tableName);
      continue;
    }

    onProgress?.(
      totalRowCount > 0 ? (processedRows / totalRowCount) * 100 : 0,
      `Importing ${tableName}...`,
    );

    // `INSERT OR REPLACE` is a DELETE followed by an INSERT, so restoring a
    // parent row fires every foreign-key cascade hanging off it: restoring
    // `lists` alone emptied `list_entries` and set `srs_cards.list_id` to NULL,
    // leaving the list with no words and its cards orphaned. An upsert touches
    // only the row named.
    const pk = PRIMARY_KEYS[tableName] ?? "id";
    const upsert = (columns: string[]) => {
      const assignments = columns
        .filter((col) => col !== pk)
        .map((col) => `${col} = excluded.${col}`)
        .join(", ");
      return `INSERT INTO ${tableName} (${columns.join(", ")})
        VALUES (${columns.map(() => "?").join(", ")})
        ON CONFLICT(${pk}) ${assignments ? `DO UPDATE SET ${assignments}` : "DO NOTHING"}`;
    };

    try {
      const rowErrors: string[] = [];
      let kept = 0;

      const version = versionColumns(present);
      const locals = new Map<unknown, LocalVersion>();
      if (version) {
        const localRows = await db.getAllAsync<LocalVersion & { pk: unknown }>(
          `SELECT ${pk} AS pk, ${version} FROM ${tableName}`,
        );
        for (const local of localRows) locals.set(local.pk, local);
      }

      const restore = async (row: any) => {
        const wanted = version ? resolveRow(row, locals.get(row[pk]), now) : row;
        if (!wanted) {
          kept++;
          // A text never changes once imported, so one missing here is filled in
          // however new the rest of the row is.
          if (tableName === "books" && row.raw_content != null) {
            await db.runAsync(
              "UPDATE books SET raw_content = ? WHERE id = ? AND raw_content IS NULL",
              [row.raw_content, row.id],
            );
          }
          return;
        }
        // A named NULL is written as NULL; an upsert does NOT fall back to the
        // column default. So a column the backup never had is left out of the
        // statement entirely, and takes its default.
        const named = cols.filter((col) => wanted[col] !== undefined);
        const values: unknown[] = named.map((col) => wanted[col]);

        // A timestamp a backup never carried is metadata, not the user's data,
        // and the schema requires it: `user_kanji_notes.updated_at` is NOT NULL
        // with no default, so every mnemonic in a pre-feature backup failed on
        // it. Supplying one restores the row; leaving it out loses the lot.
        for (const col of REQUIRED_TIMESTAMPS[tableName] ?? []) {
          if (cols.includes(col) && wanted[col] === undefined) {
            named.push(col);
            values.push(RESTORE_TIMESTAMP);
          }
        }
        await db.runAsync(upsert(named), values);
      };

      for (const row of rows) {
        processedRows++;
        // A row with no primary key would insert under a NULL one — SQLite
        // allows that in a TEXT PRIMARY KEY — and then poison sync, which keys
        // on it. Skip it rather than write it.
        if (row[pk] == null) continue;
        try {
          try {
            await restore(row);
          } catch (rowErr) {
            // This device has the same thing under another id, which the pk's
            // ON CONFLICT cannot absorb. Restore onto that id: replacing it
            // would leave the cloud's copy of it colliding on every later pull.
            const key = UNIQUE_KEYS[tableName];
            if (!key || !/UNIQUE constraint failed/i.test(String(rowErr))) throw rowErr;
            const twin = await db.getFirstAsync<{ pk: unknown }>(
              `SELECT ${pk} AS pk FROM ${tableName} WHERE ${key.map((col) => `${col} IS ?`).join(" AND ")}`,
              key.map((col) => row[col] ?? null),
            );
            if (!twin) throw rowErr;
            await restore({ ...row, [pk]: twin.pk });
          }
        } catch (rowErr) {
          // One bad row is not the table. Collect it and keep going, so a
          // truncated or hand-edited file costs that row and not the rest.
          rowErrors.push(String(rowErr));
        }
      }

      // Every row failed, so the table did: report it as before, with the
      // first row's error rather than a wrapper around it.
      if (rowErrors.length === rows.length && rows.length > 0) {
        result.failed.push({ table: tableName, error: rowErrors[0] });
        continue;
      }
      if (rowErrors.length > 0) {
        console.warn(`[Import] ${rowErrors.length} row(s) of ${tableName} failed`, rowErrors[0]);
      }

      result.succeeded.push(tableName);
      result.totalRows += rows.length - kept;
      result.keptRows += kept;
    } catch (err) {
      console.error(`[Import] Failed to import ${tableName}:`, err);
      result.failed.push({ table: tableName, error: String(err) });
      processedRows += rows.length;
    }
  }

  // Pre-feature backups have no position — assign one deterministically so
  // restored entries keep their added_at order instead of piling at the top.
  try {
    await db.runAsync(
      `UPDATE list_entries SET position = ${LIST_POSITION_RANK} WHERE position IS NULL`,
    );
  } catch (err) {
    console.error("[Import] Failed to backfill list_entries.position:", err);
  }

  // Restored rows keep their old dates, which the cursors are already past: the
  // next sync must compare everything, or none of them would reach the cloud.
  try {
    await resetSyncCursors(db);
  } catch (err) {
    console.error("[Import] Failed to reset the sync cursors:", err);
  }

  onProgress?.(100, "Done");
  return result;
}
