import { isClosedUserDbConnectionError, isStorageFullError } from "@/db/db-errors";
import { STORAGE_FULL_MESSAGE } from "@/db/storage-full";
import { noteSessionsAdded, ownSessionId } from "@/db/cleared-history";
import { SUMMARIES_MADE_KEY } from "@/db/sync-helpers";
import { dateNewSizes, keepSizesNoted } from "@/db/letter-sizes";
import { takeNothingAsSent } from "@/db/sync-helpers";
import { NotStoredError, writeForSure } from "@/db/sync-local";
import { generateId } from "@/db/helpers";
import type { WrappedUserDb } from "@/db/user-db";
import { BACKFILL_LIST_POSITIONS } from "@/db/user-migrations";
import {
  type Backup,
  fileOfText,
  type FileToRead,
  openBackup,
  UnreadableBackupError,
} from "./backup-reader";
import { countInWords, wordOf } from "./doubled-words";
import { readAroundDamage, readPart, type Reading } from "./read-around-damage";
import { IS_SPARE_CARD, type PlacedWord, putInOrder } from "./list-order";
import { isCourseList } from "./list-scope";
import { builtInListName, makeDefaultListId, UNTOUCHED_DATE } from "./seed-default-lists";

/** What a damaged database has, and could not be read. */
export interface Unread {
  /** As the user knows it, in the plural. */
  what: string;
  /** Null if nothing tells how many. */
  rows: number | null;
  /** How many there are in all, as far as is known. */
  of: number | null;
}

export interface BackupOutcome {
  /** The tables of which there is anything in the backup. */
  succeeded: string[];
  /** Those that could not be read, or not whole. */
  failed: string[];
  unread: Unread[];
}

export interface ImportResult {
  succeeded: string[];
  failed: { table: string; error: string }[];
  skipped: string[];
  totalRows: number;
  /** Rows left alone because this device holds the same or a newer version. */
  keptRows: number;
  /** Things that could not be restored as rows, those of the tables in `failed` included. */
  refusedRows: number;
  /** The names given to lists of which the file had only the words. */
  recoveredLists: string[];
}

/** What `failed` says when only a part of a table could be read. */
const someOf = (table: string) => `some ${table}`;

/** Also when the text of a book could not be read. */
export const SOME_BOOKS = someOf("books");

interface BackupTable {
  name: string;
  query: string;
}

export const BACKUP_TABLES: BackupTable[] = [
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
      "SELECT id, entry_id, kanji_literal, list_id, practice_mode, correct, response_ms, typed_answer, reviewed_at, session_id, assisted, day_shift FROM practice_events",
  },
  {
    name: "confusion_pairs",
    query:
      "SELECT id, entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b, confusion_type, confusion_count, last_confused_at, created_at, updated_at, deleted_at FROM confusion_pairs",
  },
  {
    name: "confusion_events",
    query:
      "SELECT id, entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b, confusion_type, list_id, practice_mode, confused_at, day_shift FROM confusion_events",
  },
  {
    name: "books",
    // `raw_content` is read separately, one book at a time — see readBookTexts.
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
      "SELECT id, session_id, list_id, practice_mode, started_at, duration_ms, total_items, correct_count, days FROM practice_sessions",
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
 * The date of a restored row that has none, which sync would never push. One
 * past the epoch: a first sync pushes `updated_at > epoch`, and any real date in
 * the cloud must outrank it.
 */
const UNKNOWN_DATE = new Date(1).toISOString();

/** How many rows one statement writes. More of them gain little. */
const ROWS_AT_ONCE = 100;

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

/**
 * Where a table in `IMPORT_ORDER` has a primary key that is not `id`. A wrong
 * name makes `ON CONFLICT(pk)` throw, so this list is checked against the
 * schema by `lib/data-backup.test.ts`.
 */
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
    "day_shift",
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
    "day_shift",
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
    "days",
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

/** What the user calls the rows of a table. */
const NAMES: Record<string, string> = {
  lists: "lists",
  list_entries: "words in lists",
  srs_cards: "flashcards",
  review_logs: "reviews",
  practice_events: "answers",
  confusion_pairs: "pairs of mixed-up words",
  confusion_events: "mix-ups",
  books: "books",
  furigana_pins: "corrected readings",
  user_kanji_notes: "kanji notes",
  practice_sessions: "practice sessions",
  game_scores: "game scores",
  course_progress: "steps of the course",
  review_marks: "marked words",
};
export const TEXTS = "texts of books";

const inFull = (n: number) => n.toLocaleString("en-US");

/** "12 of 4,300 reviews, all 31 lists, some answers" */
export function describeUnread({ succeeded, unread }: BackupOutcome): string {
  if (succeeded.length === 0) return "everything";
  const describe = ({ what, rows, of }: Unread) => {
    if (of !== null && rows === of) return `all ${of > 1 ? `${inFull(of)} ` : ""}${what}`;
    if (rows === null || of === null) return `${rows === null ? "some" : inFull(rows)} ${what}`;
    return `${inFull(rows)} of ${inFull(of)} ${what}`;
  };
  return unread.map(describe).join(", ");
}

/**
 * For a book behind a damaged text, where most of its row lies. The index of the library has all but
 * the place that builds before March 2026 stored.
 */
const readBookFromIndex = (db: WrappedUserDb, columns: string[]) => async (place: number) => {
  const known = columns.map((name) => (name === "scroll_position" ? `0 AS ${name}` : name));
  const query = `SELECT ${known.join(", ")} FROM books INDEXED BY idx_books_library WHERE deleted_at IS NULL AND rowid = ?`;
  const found = await readPart<Record<string, unknown>>(db, query, columns.length, [place]).catch(
    () => null,
  );
  return found?.rows[0] ?? null;
};

/**
 * Each book with its text, one at a time, as together they can be more than a phone can hold.
 * Counts in `texts` how many could not be read, and of how many.
 */
async function* withTexts(
  db: WrappedUserDb,
  books: any[],
  texts: { lost: number; of: number },
): AsyncGenerator<any[]> {
  const read = (id: string, from: string) => {
    const query = `SELECT raw_content FROM ${from} WHERE id = ? AND raw_content IS NOT NULL LIMIT 1`;
    return readPart<{ raw_content: string }>(db, query, 1, [id]);
  };
  await dateNewSizes(db, books);
  for (const book of books) {
    let text: string | null = null;
    if (book.deleted_at == null) {
      texts.of++;
      try {
        // In a damaged database the index may be unreadable, have lost the book, or name a
        // double without the text.
        const byIndex = await read(book.id, "books").catch(() => null);
        const found = byIndex?.rows.length ? byIndex : await read(book.id, "books NOT INDEXED");
        text = found.rows[0]?.raw_content ?? null;
        if (!found.rows.length && !found.isWhole) texts.lost++;
      } catch (err) {
        console.error(`[Recovery] Failed to back up the text of book ${book.id}:`, err);
        texts.lost++;
      }
    }
    yield [{ ...book, raw_content: text }];
  }
}

const columnsOf = (query: string) =>
  query.slice("SELECT ".length, query.indexOf(" FROM ")).split(", ");

export const newOutcome = (): BackupOutcome => ({ succeeded: [], failed: [], unread: [] });

/**
 * All that a backup holds, table by table and some rows at a time, as far as it can be read.
 * `outcome` is known at the end.
 */
export async function* readTables(
  db: WrappedUserDb,
  outcome: BackupOutcome,
): AsyncGenerator<{ table: string; rows: any[] }> {
  for (const { name, query } of BACKUP_TABLES) {
    const what = NAMES[name];
    const texts = { lost: 0, of: 0 };
    let given = 0;
    const give = async function* (
      columns: string[],
    ): AsyncGenerator<{ table: string; rows: any[] }, Reading> {
      const elsewhere = name === "books" ? readBookFromIndex(db, columns) : undefined;
      const reading = readAroundDamage(db, name, columns, elsewhere);
      for (;;) {
        const next = await reading.next();
        if (next.done) return next.value;
        const parts = name === "books" ? withTexts(db, next.value, texts) : [next.value];
        for await (const rows of parts) {
          given += rows.length;
          yield { table: name, rows };
        }
      }
    };
    /** With the rows that were read in the file all the same. */
    const note = (rows: number | null, of: number | null) => {
      outcome.failed.push(given > 0 ? someOf(name) : name);
      outcome.unread.push({ what, rows, of });
    };
    try {
      let result: Reading;
      try {
        result = yield* give(columnsOf(query));
      } catch (err) {
        // This runs on a database that failed to open or migrate, which is
        // exactly when a column the query names may not exist yet. Falling back
        // to the columns the table really has rescues the rows instead of
        // reporting the whole table as lost — a missing `new_per_session` used to
        // cost the user every list, and a missing `simple_relearning` every card.
        //
        // Only for a missing column. A locked or absent table must stay
        // a failure: re-selecting fewer columns would report a clean rescue of
        // whatever came back, and the recovery screen would believe it.
        const present = /no such column/i.test(String(err))
          ? await existingColumns(db, name)
          : null;
        const usable = TABLE_COLUMNS[name]?.filter(
          (col) => present?.has(col) && col !== "raw_content",
        );
        if (!usable?.length) throw err;
        result = yield* give(usable);
      }
      const { read, lost } = result;
      if (read === 0 && lost === 0) yield { table: name, rows: [] };
      if (lost !== 0) note(lost, lost === null ? null : read + lost);
    } catch (err) {
      console.error(`[Recovery] Failed to backup ${name}:`, err);
      note(null, null);
    }
    if (given > 0 || !outcome.failed.includes(name)) outcome.succeeded.push(name);
    if (texts.lost > 0) {
      if (!outcome.failed.includes(SOME_BOOKS)) outcome.failed.push(SOME_BOOKS);
      outcome.unread.push({ what: TEXTS, rows: texts.lost, of: texts.of });
    }
  }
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
  const untouched = present.has("is_default")
    ? `is_default = 1 AND updated_at IN (created_at, '${UNTOUCHED_DATE}')`
    : "0";
  return `updated_at, deleted_at, ${untouched} AS untouched`;
}

const shift = (iso: string, ms: number) => {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso : new Date(time + ms).toISOString();
};

/** How well this device knows the cloud: whether it has ever synced, or just did. */
async function syncState(db: WrappedUserDb, now: string) {
  const read = async (key: string) => {
    try {
      return await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_meta WHERE key = ?",
        [key],
      );
    } catch {
      return null;
    }
  };
  // Not when a sync last completed: one in the background may leave news for later.
  const pulled = await read("last_pulled_at");
  const age = pulled ? Date.parse(now) - Date.parse(pulled.value) : Infinity;
  return {
    ever: !!pulled,
    justNow: Math.abs(age) < 60_000,
    pushedAt: (await read("last_pushed_at"))?.value ?? "",
  };
}

/**
 * New cards are asked in the order in which they were made. A session gives every word of these
 * lists one that lacks it, in the order of the list. It does not for a lesson of the course.
 */
const getsCardsInSession = (listId: unknown) =>
  typeof listId === "string" && !!builtInListName(listId) && !isCourseList(listId);

/**
 * Brings the words of these built-in lists into the order of the file, which the place in its row
 * is a number of. The dictionary here can have another.
 */
async function takeOrderOfFile(db: WrappedUserDb, listIds: Set<unknown>, rows: any[]) {
  const inFile = new Map<unknown, any[]>([...listIds].map((id) => [id, []]));
  for (const row of rows)
    if (isRow(row) && row.deleted_at == null) inFile.get(row.list_id)?.push(row);
  const words = [...inFile].flatMap(([listId, entries]) =>
    entries
      .sort(inListOrder)
      .map((entry, i): PlacedWord => [listId, entry.entry_id, entry.kanji_literal ?? "", i]),
  );
  await putInOrder(db, words);
  // They were made in the order from before. The next session makes them anew.
  await db.runAsync(
    `DELETE FROM srs_cards WHERE list_id IN (SELECT value FROM json_each(?)) AND ${IS_SPARE_CARD}`,
    [JSON.stringify([...listIds].filter(getsCardsInSession))],
  );
}

/** Dated 1970, a card without progress was made by the app, and stays where it is. */
const isSpareCard = (row: any) =>
  row.updated_at === UNTOUCHED_DATE && row.state === 0 && row.simple_stage == null;

/**
 * What to do with a backed-up row: the row to write, `revive` this device's own
 * deleted copy, or `keep` this device's as it is.
 *
 * The newest version wins, as in sync, except that a row live in the backup and
 * deleted here since comes back: that is what a restore is for.
 */
function resolveRow(row: any, local: LocalVersion | undefined, syncedAt: string | null) {
  // Backups from before `deleted_at` was exported cannot say which of their rows
  // were already deleted.
  const unmarked = row.deleted_at === undefined;
  const untouched =
    isSpareCard(row) ||
    (!!row.is_default && [row.created_at, UNTOUCHED_DATE].includes(row.updated_at));
  const theirs: string = untouched ? "" : (row.updated_at ?? "");
  const ours = local && !local.untouched ? (local.updated_at ?? "") : "";

  if (local && ours >= theirs) {
    // At the same date it is the same version, so an unmarked row was deleted.
    const wasLive = row.deleted_at == null && !(unmarked && ours === theirs);
    return local.deleted_at != null && wasLive ? "revive" : "keep";
  }
  if (untouched) return row;
  // Just synced, so this device holds whatever newer version the cloud had, and
  // the other devices only pull rows dated after their last sync.
  if (syncedAt) return { ...row, deleted_at: row.deleted_at ?? null, updated_at: syncedAt };
  // Otherwise the cloud may, so the row keeps its date. An unmarked one is a
  // millisecond early, so that the cloud's copy, which knows, wins the tie.
  return unmarked && row.updated_at
    ? { ...row, deleted_at: null, updated_at: shift(row.updated_at, -1) }
    : row;
}

/** Whether something in a table of a file is a row at all. A damaged file can hold anything. */
const isRow = (row: unknown) => typeof row === "object" && row !== null && !Array.isArray(row);

/**
 * The rows of a file with the ids that built-in lists have had since March 2026; before, they
 * were random. As in `unmarkOwnLists`, one not made along with others is the user's own.
 */
function withFixedListIds(backup: Backup): Backup {
  const { tables } = backup;
  if (!Array.isArray(tables.lists)) return backup;
  const builtIn = tables.lists.filter((list) => list?.is_default);
  const isFixed = (list: any) => String(list.id).startsWith("default-");
  if (builtIn.every(isFixed)) return backup;

  const fixedIds = new Map<any, string>(); // by list, as a damaged one may have no id
  const own = new Set<any>();
  for (const list of builtIn) {
    const madeTogether = builtIn.filter((other) => other.created_at === list.created_at);
    if (isFixed(list)) fixedIds.set(list, list.id);
    else if (typeof list.name === "string" && madeTogether.length > 1)
      fixedIds.set(list, makeDefaultListId(list.name));
    else own.add(list);
  }
  // A row that names no list is in none, so an id that is missing leads nowhere.
  const newIds = new Map<unknown, string>();
  for (const [list, id] of fixedIds) if (list.id != null) newIds.set(list.id, id);
  // Of two that are now the same list, the one in use has the settings and the place.
  const rank = (list: any) =>
    [list.deleted_at == null, list.updated_at !== list.created_at, list.updated_at].join();
  const lists = new Map<unknown, any>();
  for (const list of tables.lists) {
    if (!isRow(list)) {
      lists.set(Symbol(), list); // to be counted later
      continue;
    }
    const id = fixedIds.get(list) ?? newIds.get(list.id) ?? list.id;
    const other = lists.get(id);
    if (other && rank(other) >= rank(list)) continue;
    // Where another copy of it was made along with others, its words go there, and so does it.
    lists.set(
      id,
      own.has(list) && !newIds.has(list.id) ? { ...list, is_default: 0 } : { ...list, id },
    );
  }
  const withNewIds = (rows: any[]) =>
    rows.map((row) =>
      newIds.has(row?.list_id) ? { ...row, list_id: newIds.get(row.list_id) } : row,
    );
  const moved = Object.entries(tables).map(([name, rows]) => [
    name,
    Array.isArray(rows) ? withNewIds(rows) : rows,
  ]);
  return {
    ...backup,
    tables: { ...Object.fromEntries(moved), lists: [...lists.values()] },
    async *historyOf(table) {
      for await (const rows of backup.historyOf(table)) yield withNewIds(rows);
    },
  };
}

/**
 * A device makes the built-in lists only when they are wanted, the lessons with the course, but
 * a sync brings the cards in them before. A card needs its list, so the file gets it: as one
 * that nobody has touched, which is given its words when it is made here.
 */
function withListsOfCards(tables: Record<string, any[]>): Record<string, any[]> {
  const { lists = [], srs_cards } = tables;
  if (!Array.isArray(lists) || !Array.isArray(srs_cards)) return tables;
  const there = new Set(lists.map((list) => list?.id));
  const lacking = new Set<string>(srs_cards.map((card) => card?.list_id).filter(Boolean));
  const added = [...lacking].flatMap((id) => {
    const name = there.has(id) ? undefined : builtInListName(id);
    if (!name) return [];
    return { id, name, is_default: 1, created_at: UNTOUCHED_DATE, updated_at: UNTOUCHED_DATE };
  });
  return added.length > 0 ? { ...tables, lists: [...lists, ...added] } : tables;
}

/** Files from before July 2026 do not say where a word stands: it was by date, then as in the file. */
function withPositions(tables: Record<string, any[]>): Record<string, any[]> {
  if (!Array.isArray(tables.list_entries)) return tables;
  const lacking = tables.list_entries.filter(
    (entry) => isRow(entry) && entry.position == null && builtInListName(entry.list_id),
  );
  const words = new Map<unknown, number>();
  const places = new Map<unknown, number>();
  for (const entry of lacking.sort((a, b) => compare(a.added_at, b.added_at))) {
    const place = words.get(entry.list_id) ?? 0;
    words.set(entry.list_id, place + 1);
    places.set(entry, place);
  }
  const placed = (entry: any) =>
    places.has(entry) ? { ...entry, position: places.get(entry) } : entry;
  return { ...tables, list_entries: tables.list_entries.map(placed) };
}

/** The places in built-in lists that a file from a doubled device holds, counted in words. */
async function withPlacesInWords(
  tables: Record<string, any[]>,
  historyOf: Backup["historyOf"],
): Promise<Record<string, any[]>> {
  const { lists, list_entries } = tables;
  if (!Array.isArray(lists) || !Array.isArray(list_entries)) return tables;
  const started = lists.filter((list) => list?.is_default && list.study_position > 0);
  const inList = new Map<unknown, any[]>(started.map((list) => [list.id, []]));
  for (const entry of list_entries)
    if (entry && entry.deleted_at == null) inList.get(entry.list_id)?.push(entry);

  const places = new Map<unknown, number>();
  for (const { id, study_position } of started) {
    const entries = inList.get(id)!;
    if (new Set(entries.map(wordOf)).size === entries.length) continue;
    const here: any[] = [];
    for await (const answers of historyOf("practice_events"))
      for (const answer of answers) if (answer?.list_id === id) here.push(answer);
    places.set(id, countInWords(entries.sort(inListOrder), study_position, here));
  }
  const counted = (list: any) =>
    places.has(list?.id) ? { ...list, study_position: places.get(list.id) } : list;
  return { ...tables, lists: lists.map(counted) };
}

/** A session that was put back once is the same one as in an older file. */
function withOwnSessionIds(tables: Record<string, any[]>): Record<string, any[]> {
  if (!Array.isArray(tables.practice_sessions)) return tables;
  const sessions = tables.practice_sessions.map((row) =>
    typeof row?.id === "string" ? { ...row, id: ownSessionId(row.id) } : row,
  );
  return { ...tables, practice_sessions: sessions };
}

const compare = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);

const inListOrder = (a: any, b: any) =>
  (a.position ?? -1) - (b.position ?? -1) || compare(a.added_at, b.added_at) || compare(a.id, b.id);

const wordInList = (entry: any) => JSON.stringify([entry.list_id, wordOf(entry)]);

/** The built-in lists here and the entry of each of their words, a live one if there is one. */
async function readBuiltInWords(db: WrappedUserDb) {
  const lists = await db.getAllAsync<{ id: string }>("SELECT id FROM lists WHERE is_default = 1");
  const entries = await db.getAllAsync<{
    id: string;
    list_id: string;
    position: number | null;
    live: number;
  }>(
    `SELECT id, list_id, entry_id, kanji_literal, position, deleted_at IS NULL AS live
     FROM list_entries
     WHERE list_id IN (SELECT id FROM lists WHERE is_default = 1) ORDER BY live`,
  );
  /** The first place behind the words of each list. */
  const ends = new Map<unknown, number>();
  for (const { list_id, position } of entries)
    ends.set(list_id, Math.max(ends.get(list_id) ?? 0, (position ?? -1) + 1));
  return {
    lists: new Set<unknown>(lists.map((list) => list.id)),
    words: new Map(
      entries.map((entry) => [wordInList(entry), { id: entry.id, live: !!entry.live }]),
    ),
    ends,
  };
}

/**
 * Restore a backup in one transaction: if this throws, the database is as it was. Single
 * rows it refuses are left out and counted. A file that is in memory can be given as its text.
 */
export async function importBackup(
  db: WrappedUserDb,
  file: FileToRead | string,
  onProgress?: (percent: number, label: string) => void,
): Promise<ImportResult> {
  onProgress?.(0, "Reading the file...");
  const read = await openBackup(typeof file === "string" ? fileOfText(file) : file);
  const { historyOf, ...backup } = withFixedListIds(read);
  const tables = withOwnSessionIds(
    await withPlacesInWords(withPositions(withListsOfCards(backup.tables)), historyOf),
  );

  // Count total rows across all tables for progress tracking
  let totalRowCount = 0;
  for (const tableName of IMPORT_ORDER) {
    const rows = tables[tableName];
    totalRowCount += Array.isArray(rows) ? rows.length : (backup.history[tableName] ?? 0);
  }

  const result = await writeForSure(db, (tx) =>
    restoreTables(tx, { ...backup, tables, historyOf }, totalRowCount, onProgress),
  );
  onProgress?.(100, "Done");
  return result;
}

/** What to tell the user about an error of `importBackup`. */
export function describeFailedImport(err: unknown): string {
  // It may have been stored just before the database went, so this claims nothing about that.
  if (isClosedUserDbConnectionError(err)) return (err as Error).message;
  const reason = isStorageFullError(err)
    ? STORAGE_FULL_MESSAGE
    : err instanceof Error
      ? err.message
      : "Invalid backup file.";
  return `Nothing from the file was imported.\n\n${reason}`;
}

/** One refused row is left out, but without a database, room or transaction all of it is. */
const endsRestore = (err: unknown) =>
  isClosedUserDbConnectionError(err) ||
  isStorageFullError(err) ||
  err instanceof NotStoredError ||
  err instanceof UnreadableBackupError;

/**
 * The backup of a damaged database can hold a row twice. The one changed last stays, with a
 * book's text if only the other has it, as in `dropOlderDoubles`.
 */
function newestOfEach(rows: any[], pk: string): any[] {
  const newest = new Map<unknown, any>();
  for (const row of rows) {
    // One without a key costs only itself.
    const id = row?.[pk] ?? Symbol();
    const other = newest.get(id);
    if (!other) {
      newest.set(id, row);
      continue;
    }
    const isOlder = (row.updated_at ?? "") < (other.updated_at ?? "");
    const [kept, dropped] = isOlder ? [other, row] : [row, other];
    const hasText = kept.raw_content != null || dropped.raw_content == null;
    newest.set(id, hasText ? kept : { ...kept, raw_content: dropped.raw_content });
  }
  return [...newest.values()];
}

/** A row of a file that is to go in along with others. */
interface Waiting {
  row: any;
  /** The same under the id it gets here, and which word it is, if it is in a built-in list. */
  own: any;
  word?: string;
  columns: string[];
  values: any[];
}

const RECOVERED = "Recovered list";
/** With another ending too, as a compare knows a row by the last characters of its id and its date. */
const recoveredId = <T>(id: T) => (id == null ? id : `recovered-${id}_`);

/**
 * With a list for the words that name one which neither the file nor this device has, as the backup
 * of a damaged database can lack the row of a list. It, its words, their cards and the reviews of
 * those get ids made from those in the file. So nothing done to it reaches the real list, which
 * another device may still have, and the same file makes it once. Built-in lists and those of the
 * course are made anyway, and temporary ones are not missed.
 */
async function withRecoveredLists(
  db: WrappedUserDb,
  backup: Backup,
  now: string,
): Promise<{ backup: Backup; names: string[] }> {
  const { tables } = backup;
  const nothing = { backup, names: [] };
  // Spoilt, which is reported as for any table.
  if (tables.lists && !Array.isArray(tables.lists)) return nothing;
  const rowsOf = (table: string) =>
    (Array.isArray(tables[table]) ? tables[table] : []).filter(isRow) as Record<string, any>[];
  // All columns, as a database from an older build can lack `deleted_at`.
  const here = await db.getAllAsync<{ id: string; name: string; deleted_at?: string | null }>(
    "SELECT * FROM lists",
  );
  const nameOf = new Map([...rowsOf("lists"), ...here].map(({ id, name }) => [id, name]));
  const names = new Set(nameOf.values());
  // Nobody would see them in a list that was deleted here. One in the file comes back with them.
  const isLive = (list: { deleted_at?: string | null }) => list.deleted_at == null;
  const known = new Set([...rowsOf("lists"), ...here.filter(isLive)].map(({ id }) => id));
  const since = new Map<string, string>();
  for (const { list_id: id, added_at, deleted_at } of newestOfEach(rowsOf("list_entries"), "id")) {
    if (typeof id !== "string" || deleted_at != null || known.has(id)) continue;
    if (/^(default-|_smart_|_marked_)/.test(id) || isCourseList(id)) continue;
    const first = since.get(id);
    if (first === undefined || added_at < first) since.set(id, String(added_at ?? ""));
  }
  if (since.size === 0) return nothing;

  // How it was studied, or its cards would not be asked.
  const modes = new Map<string, string>();
  const cards = new Set<unknown>();
  for (const { id: card, list_id: id, simple_stage, reps } of rowsOf("srs_cards")) {
    if (!since.has(id)) continue;
    cards.add(card);
    if (simple_stage != null) modes.set(id, "simple_srs");
    else if (reps > 0 && !modes.has(id)) modes.set(id, "srs");
  }
  // As old as its newest word, so that what was done with it since an earlier restore stays.
  const dates = new Map<string, string>();
  for (const { list_id: id, updated_at } of rowsOf("list_entries"))
    if (since.has(id) && updated_at > (dates.get(id) ?? "")) dates.set(id, updated_at);

  let n = 1;
  const lists = [...since]
    .sort(([, a], [, b]) => compare(a, b))
    .map(([lost]) => {
      const id = recoveredId(lost);
      let name = nameOf.get(id) ?? RECOVERED;
      while (!nameOf.has(id) && names.has(name)) name = `${RECOVERED} ${++n}`;
      names.add(name);
      const mode = modes.has(lost) ? { flashcard_mode: modes.get(lost), configured: 1 } : {};
      const updated_at = dates.get(lost);
      return { id, name, is_default: 0, ...mode, created_at: now, updated_at, deleted_at: null };
    });

  const withOwnIds = (rows: any[], column: string, lost: { has(id: unknown): boolean }) =>
    rows.map((row) =>
      isRow(row) && lost.has(row[column])
        ? { ...row, id: recoveredId(row.id), [column]: recoveredId(row[column]) }
        : row,
    );
  // The file can have an earlier one of the same words that was deleted, which would win.
  const made = new Set(lists.map(({ id }) => id));
  const replaced = new Set(
    rowsOf("lists").flatMap((list) => (made.has(list.id) && !isLive(list) ? list.id : [])),
  );
  const isReplaced = (row: any, column: string) =>
    isRow(row) && row.deleted_at != null && replaced.has(row[column]);
  const listsInFile = (tables.lists ?? []).filter((list) => !isReplaced(list, "id"));
  const changed: Record<string, any[]> = { ...tables, lists: [...listsInFile, ...lists] };
  for (const [table, column, lost] of [
    ["list_entries", "list_id", since],
    ["srs_cards", "list_id", since],
    ["review_logs", "card_id", cards],
  ] as const)
    if (Array.isArray(tables[table])) {
      const rows = tables[table].filter((row) => !isReplaced(row, column));
      changed[table] = withOwnIds(rows, column, lost);
    }
  return {
    names: lists.map(({ name }) => name),
    backup: {
      ...backup,
      tables: changed,
      async *historyOf(table) {
        for await (const rows of backup.historyOf(table))
          yield table === "review_logs" ? withOwnIds(rows, "card_id", cards) : rows;
      },
    },
  };
}

async function restoreTables(
  db: WrappedUserDb,
  file: Backup,
  totalRowCount: number,
  onProgress?: (percent: number, label: string) => void,
): Promise<ImportResult> {
  const result: ImportResult = {
    succeeded: [],
    failed: [],
    skipped: [],
    totalRows: 0,
    keptRows: 0,
    refusedRows: 0,
    recoveredLists: [],
  };
  const now = new Date().toISOString();
  const { backup, names } = await withRecoveredLists(db, file, now);
  const { tables, history, historyOf } = backup;
  result.recoveredLists = names;
  let processedRows = 0;
  /** Built-in lists whose place is that of the file now. */
  const placedByFile = new Set<unknown>();
  const synced = await syncState(db, now);

  // The next sync compares everything, because rows that kept their dates are
  // older than its cursors and would never be pushed. None passes for sent.
  const noteSizes = await keepSizesNoted(db);
  await takeNothingAsSent(db);

  for (const tableName of IMPORT_ORDER) {
    const rows = tables[tableName];
    /** How many rows the file has, of a table that is read from it only now. */
    const inFile = history[tableName];
    if (!inFile && (!rows || rows.length === 0)) {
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
    const upsert = (columns: string[], count = 1) => {
      const assignments = columns
        .filter((col) => col !== pk)
        .map((col) => `${col} = excluded.${col}`)
        .join(", ");
      const values = `(${columns.map(() => "?").join(", ")})`;
      return `INSERT INTO ${tableName} (${columns.join(", ")})
        VALUES ${Array(count).fill(values).join(", ")}
        ON CONFLICT(${pk}) ${assignments ? `DO UPDATE SET ${assignments}` : "DO NOTHING"}`;
    };

    try {
      const rowErrors: string[] = [];
      let kept = 0;
      let written = 0;

      const version = versionColumns(present);
      // Rows without a version never change, and are written again. Only the table tells how many
      // of them are new.
      const countRows = async () =>
        (await db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM ${tableName}`))!
          .count;
      const countBefore = version ? 0 : await countRows();
      const locals = new Map<unknown, LocalVersion>();
      if (version) {
        const localRows = await db.getAllAsync<LocalVersion & { pk: unknown }>(
          `SELECT ${pk} AS pk, ${version} FROM ${tableName}`,
        );
        for (const local of localRows) locals.set(local.pk, local);
      }

      const asWritten = (row: any) => {
        // A named NULL is written as NULL; an upsert does NOT fall back to the
        // column default. So a column the backup never had is left out of the
        // statement entirely, and takes its default.
        const dated = row.updated_at == null ? { ...row, updated_at: UNKNOWN_DATE } : row;
        // So is a text the backup has none of, or it would blank the one here.
        const columns = cols.filter((col) =>
          col === "raw_content" ? dated[col] != null : dated[col] !== undefined,
        );
        return { columns, values: columns.map((col) => dated[col]) };
      };
      const write = async (row: any) => {
        const { columns, values } = asWritten(row);
        await db.runAsync(upsert(columns), values);
        written++;
        if (tableName === "lists" && row.is_default) placedByFile.add(row[pk]);
      };

      const resolve = (row: any) => {
        const local = locals.get(row[pk]);
        // Built-in lists are only deleted along with all others, and made anew on the next
        // visit. That does not happen for a deletion from a file, so it is not taken over.
        if (tableName === "lists" && row.is_default && row.deleted_at != null && local)
          return "keep";
        return version ? resolveRow(row, local, synced.justNow ? now : null) : row;
      };

      const restore = async (row: any) => {
        const wanted = resolve(row);
        if (wanted !== "keep" && wanted !== "revive") return write(wanted);

        if (wanted === "revive") {
          // As it was when it was deleted, to keep what was done after the backup.
          // Dated after the deletion, or the cloud's copy of that would win; and
          // now, for the devices that have pulled it. If none can have, one of
          // them may have changed the row since, and that should win.
          const deleted = locals.get(row[pk])?.updated_at ?? "";
          const shared = synced.justNow || deleted <= synced.pushedAt;
          await db.runAsync(
            `UPDATE ${tableName} SET deleted_at = NULL, updated_at = ? WHERE ${pk} = ?`,
            [shared && deleted < now ? now : shift(deleted, 1), row[pk]],
          );
          written++;
          // Its words went with it, and its place counts also those that the file lacks.
          if (tableName === "lists" && row.is_default) {
            const words = "UPDATE list_entries SET deleted_at = NULL WHERE list_id = ?";
            written += (await db.runAsync(words, [row[pk]])).changes;
          }
        } else {
          kept++;
        }
        // A text never changes once imported, so one missing here is filled in.
        if (tableName === "books" && row.raw_content != null) {
          await db.runAsync(
            "UPDATE books SET raw_content = ? WHERE id = ? AND raw_content IS NULL",
            [row.raw_content, row.id],
          );
        }
      };

      // Each device gives the words of a built-in list ids of its own, so they are told by
      // what they are. None is ever removed by the user: a deleted one went with its list.
      const builtIn = tableName === "list_entries" ? await readBuiltInWords(db) : null;
      const underOwnId = (row: any, words: Map<string, { id: string; live: boolean }>) => {
        const here = words.get(wordInList(row));
        if (row.deleted_at != null || here?.live) return "keep";
        // Where the place is not that of the file, a word in the midst of the list would shift it.
        const end = placedByFile.has(row.list_id) ? 0 : (builtIn?.ends.get(row.list_id) ?? 0);
        const position = end + (Number(row.position) || 0);
        // Not the file's id: a sync can have brought that word already, under the list's old id.
        return { ...row, id: here?.id ?? generateId(), position };
      };
      const restoreBuiltInWord = async (row: any, words: Map<string, any>) => {
        const own = underOwnId(row, words);
        if (own === "keep") {
          kept++;
          return;
        }
        await restore(own);
        words.set(wordInList(row), { id: own.id, live: true });
      };

      // Until a hard sync's cards are back, a backup can hold reviews without one.
      // Refused by the database, they would bring up the recovery screen.
      const cards =
        tableName === "review_logs" &&
        new Set(
          (await db.getAllAsync<{ id: string }>("SELECT id FROM srs_cards")).map((c) => c.id),
        );

      const restoreAlone = async (row: any) => {
        try {
          if (builtIn?.lists.has(row.list_id)) await restoreBuiltInWord(row, builtIn.words);
          else await restore(row);
        } catch (rowErr) {
          // This device has the same thing under another id, which the pk's
          // ON CONFLICT cannot absorb. Two ids for it, one here and one in the
          // cloud, fail every later pull, so keep the one the cloud has: this
          // device's if it has ever synced, and the backup's if it has not.
          const key = UNIQUE_KEYS[tableName];
          // The native error does not name the constraint; finding a twin does.
          if (!key || !/constraint/i.test(String(rowErr))) throw rowErr;
          const twin = await db.getFirstAsync<{ pk: unknown }>(
            `SELECT ${pk} AS pk FROM ${tableName} WHERE ${key.map((col) => `${col} IS ?`).join(" AND ")}`,
            key.map((col) => row[col] ?? null),
          );
          if (!twin) throw rowErr;
          await restore({ ...row, [pk]: twin.pk });
          if (!synced.ever) {
            await db.runAsync(`UPDATE ${tableName} SET ${pk} = ? WHERE ${pk} = ?`, [
              row[pk],
              twin.pk,
            ]);
          }
        }
      };

      // One bad row is not the table. Collect it and keep going, so a
      // truncated or hand-edited file costs that row and not the rest.
      const attempt = async (work: () => Promise<void>) => {
        try {
          await work();
        } catch (rowErr) {
          if (endsRestore(rowErr)) throw rowErr;
          rowErrors.push(String(rowErr));
        }
      };

      // Rows that only have to be written wait for each other, to go in with one statement.
      let waiting: Waiting[] = [];
      const writeWaiting = async () => {
        const together = waiting;
        waiting = [];
        if (together.length === 0) return;
        if (together.length === 1) return attempt(() => restoreAlone(together[0].row));
        try {
          const values = together.flatMap((each) => each.values);
          await db.runAsync(upsert(together[0].columns, together.length), values);
          written += together.length;
          for (const { row, word, own } of together) {
            if (word) builtIn?.words.set(word, { id: own.id, live: true });
            if (tableName === "lists" && row.is_default) placedByFile.add(row[pk]);
          }
        } catch (err) {
          if (endsRestore(err)) throw err;
          // A refused statement leaves none of them behind.
          for (const { row } of together) await attempt(() => restoreAlone(row));
        }
      };

      const add = async (row: any) => {
        let own = row;
        let word: string | undefined;
        if (builtIn?.lists.has(row.list_id)) {
          word = wordInList(row);
          // What becomes of this one depends on whether the other one goes in.
          if (waiting.some((other) => other.word === word)) await writeWaiting();
          own = underOwnId(row, builtIn.words);
        }
        const wanted = own === "keep" ? own : resolve(own);
        // The texts of books can be too long for one statement.
        if (wanted === "keep" || wanted === "revive" || tableName === "books") {
          await writeWaiting();
          return restoreAlone(row);
        }
        const { columns, values } = asWritten(wanted);
        const isSame = waiting[0]?.columns.join() === columns.join();
        if (!isSame || waiting.length === ROWS_AT_ONCE) await writeWaiting();
        waiting.push({ row, own, word, columns, values });
      };

      if (!inFile && !Array.isArray(rows)) throw new Error("This is not a list of rows");
      let wantedCount = 0;
      const addAll = async (some: any[]) => {
        const wantedRows = newestOfEach(some, pk);
        wantedCount += wantedRows.length;
        processedRows += some.length - wantedRows.length;
        for (const row of wantedRows) {
          processedRows++;
          if (!isRow(row)) {
            rowErrors.push("This is not a row");
            continue;
          }
          // A row with no primary key would insert under a NULL one — SQLite
          // allows that in a TEXT PRIMARY KEY — and then poison sync, which keys
          // on it. Skip it rather than write it.
          if (row[pk] == null) continue;
          if (tableName === "srs_cards" && isSpareCard(row) && getsCardsInSession(row.list_id))
            continue;
          if (cards && !cards.has(row.card_id)) {
            rowErrors.push(`No card for review ${row.id}`);
            continue;
          }
          await attempt(() => add(row));
        }
      };
      if (inFile) {
        for await (const some of historyOf(tableName)) {
          await addAll(some);
          onProgress?.((processedRows / totalRowCount) * 100, `Importing ${tableName}...`);
        }
      } else await addAll(rows);
      await writeWaiting();
      if (tableName === "list_entries" && placedByFile.size > 0)
        await takeOrderOfFile(db, placedByFile, rows);

      result.refusedRows += rowErrors.length;
      // Every row failed, so the table did: report it as before, with the
      // first row's error rather than a wrapper around it.
      if (rowErrors.length === wantedCount) {
        result.failed.push({ table: tableName, error: rowErrors[0] });
        continue;
      }
      if (rowErrors.length > 0) {
        console.warn(`[Import] ${rowErrors.length} row(s) of ${tableName} failed`, rowErrors[0]);
      }

      // They are to come back also if the history was cleared before this.
      if (tableName === "practice_sessions") {
        const ids = rows.map((row) => row?.[pk]).filter((id) => typeof id === "string");
        await noteSessionsAdded(db, now, ids);
      }

      if (!version) {
        const added = (await countRows()) - countBefore;
        kept += written - added;
        written = added;
      }
      result.succeeded.push(tableName);
      result.totalRows += written;
      result.keptRows += kept;
    } catch (err) {
      if (endsRestore(err)) throw err;
      console.error(`[Import] Failed to import ${tableName}:`, err);
      result.failed.push({ table: tableName, error: String(err) });
      const count = inFile ?? (Array.isArray(rows) ? rows.length : 0);
      result.refusedRows += count;
      processedRows += count;
    }
  }

  // Left out, the next sync takes every size here for a later one.
  await noteSizes().catch((err) => {
    if (endsRestore(err)) throw err;
    console.error("[Import] The letter sizes will all be asked for:", err);
  });

  // Its answers are older than what this device has looked at.
  await db.runAsync("DELETE FROM app_flags WHERE key = ?", [SUMMARIES_MADE_KEY]).catch((err) => {
    if (endsRestore(err)) throw err;
    console.error("[Import] Summaries will not be made of the answers:", err);
  });

  // Pre-feature backups have no position — assign one deterministically so
  // restored entries keep their added_at order instead of piling at the top.
  try {
    await db.runAsync(BACKFILL_LIST_POSITIONS);
  } catch (err) {
    if (endsRestore(err)) throw err;
    console.error("[Import] Failed to backfill list_entries.position:", err);
  }

  return result;
}
