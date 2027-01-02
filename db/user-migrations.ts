/**
 * User DB migrations — shared between native/web providers and the sync engine.
 * Both user-provider.native.tsx and user-provider.web.tsx import this array.
 */
import type { WrappedUserDb } from "./user-db";

/** Gives entries with no position the place their list showed them in: by added_at,
 *  then as they were inserted, since an import dates many words alike. Ranked in one
 *  pass, because counting the entries before each one takes minutes on a long list. */
export const BACKFILL_LIST_POSITIONS = `UPDATE list_entries SET position = ranked.place
   FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY list_id ORDER BY added_at, rowid) - 1 AS place
     FROM list_entries) AS ranked
   WHERE ranked.id = list_entries.id AND list_entries.position IS NULL`;

/** Takes the built-in mark off a list the user made under a built-in list's name.
 *  Built-in lists were made several at a time, with one date. One left alone by a
 *  launch cut short stays as the user's: too many lists is better than too few. */
const unmarkOwnLists = (names: string) =>
  `UPDATE lists SET is_default = 0 WHERE is_default = 1 AND name IN (${names})
     AND created_at NOT IN (SELECT created_at FROM lists WHERE is_default = 1
       GROUP BY created_at HAVING COUNT(*) > 1)`;

/** The built-in lists of before they had fixed ids. Those with one stay, however late this runs. */
const OLD_BUILT_IN_LISTS = "is_default = 1 AND id NOT LIKE 'default-%'";

const DATE_LIST_ENTRIES = "UPDATE list_entries SET updated_at = added_at WHERE updated_at IS NULL";
const DATE_CONFUSION_PAIRS =
  "UPDATE confusion_pairs SET updated_at = last_confused_at WHERE updated_at IS NULL";

/**
 * An edit made while the row has a date in the future, from a device whose clock was ahead,
 * is dated just after that. With its own, earlier date the sync would undo it.
 *
 * It moves on by the edit's own milliseconds, or two devices that each edit the row before
 * they sync would give it one date, and stay different. And by 50 ms, well past the 1 to 10 by
 * which the app dates its own changes: 5 ms later a sync takes only a card's list from it.
 *
 * The time is looked at last, as nearly every edit has the later date. A date that is none
 * stays as the edit has it.
 */
const dateAfterFutureOne = (table: string, pk = "id") =>
  `CREATE TRIGGER IF NOT EXISTS ${table}_after_future_date
   AFTER UPDATE OF updated_at ON ${table}
   WHEN NEW.updated_at < OLD.updated_at
     AND OLD.updated_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   BEGIN
     UPDATE ${table} SET updated_at = COALESCE(
       strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+0.050 seconds',
         '+0' || substr(strftime('%f', NEW.updated_at), 3) || ' seconds'),
       NEW.updated_at)
     WHERE ${pk} = NEW.${pk};
   END`;

export const USER_DB_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS lists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS list_entries (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    entry_id INTEGER NOT NULL,
    added_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS srs_cards (
    id TEXT PRIMARY KEY,
    entry_id INTEGER NOT NULL,
    list_id TEXT REFERENCES lists(id) ON DELETE SET NULL,
    due TEXT NOT NULL,
    stability REAL NOT NULL,
    difficulty REAL NOT NULL,
    elapsed_days INTEGER NOT NULL,
    scheduled_days INTEGER NOT NULL,
    reps INTEGER NOT NULL,
    lapses INTEGER NOT NULL,
    state INTEGER NOT NULL,
    last_review TEXT,
    front_mode TEXT NOT NULL DEFAULT 'kanji',
    back_mode TEXT NOT NULL DEFAULT 'english',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS review_logs (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES srs_cards(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL,
    state INTEGER NOT NULL,
    due TEXT NOT NULL,
    stability REAL NOT NULL,
    difficulty REAL NOT NULL,
    elapsed_days INTEGER NOT NULL,
    scheduled_days INTEGER NOT NULL,
    reviewed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_srs_cards_due ON srs_cards(due)`,
  `CREATE INDEX IF NOT EXISTS idx_srs_cards_state ON srs_cards(state)`,
  `CREATE INDEX IF NOT EXISTS idx_srs_cards_list ON srs_cards(list_id)`,
  // Each made an index that the last steps drop: others begin with the same column.
  "DROP INDEX IF EXISTS idx_list_entries_list",
  "DROP INDEX IF EXISTS idx_review_logs_card",
  `ALTER TABLE lists ADD COLUMN flashcard_mode TEXT NOT NULL DEFAULT 'add_order'`,
  `ALTER TABLE lists ADD COLUMN front_faces TEXT NOT NULL DEFAULT '["kanji"]'`,
  `ALTER TABLE lists ADD COLUMN back_faces TEXT NOT NULL DEFAULT '["english"]'`,
  `ALTER TABLE lists ADD COLUMN study_position INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE lists ADD COLUMN configured INTEGER NOT NULL DEFAULT 0`,
  `UPDATE lists SET configured = 1`,
  `CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '',
    aozora_id INTEGER,
    source TEXT NOT NULL DEFAULT 'import',
    raw_content TEXT,
    html_content TEXT,
    scroll_position REAL NOT NULL DEFAULT 0,
    font_size INTEGER NOT NULL DEFAULT 22,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_read_at TEXT
  )`,
  `ALTER TABLE books ADD COLUMN source_id TEXT`,
  `ALTER TABLE lists ADD COLUMN auto_play_audio INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE srs_cards ADD COLUMN simple_stage INTEGER DEFAULT NULL`,
  `ALTER TABLE srs_cards ADD COLUMN simple_n REAL DEFAULT NULL`,
  `ALTER TABLE srs_cards ADD COLUMN simple_interval REAL DEFAULT NULL`,
  `ALTER TABLE lists ADD COLUMN confusion_detection INTEGER NOT NULL DEFAULT 1`,
  `ALTER TABLE srs_cards ADD COLUMN last_confusion_check TEXT DEFAULT NULL`,
  `ALTER TABLE lists ADD COLUMN voice_mode INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE lists ADD COLUMN typing_mode INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE lists ADD COLUMN disable_flip_animation INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE lists ADD COLUMN disable_swipe_animation INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE list_entries ADD COLUMN kanji_literal TEXT DEFAULT NULL`,
  `ALTER TABLE srs_cards ADD COLUMN kanji_literal TEXT DEFAULT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_list_entries_kanji ON list_entries(kanji_literal)`,
  `CREATE INDEX IF NOT EXISTS idx_srs_cards_kanji ON srs_cards(kanji_literal)`,
  `CREATE TABLE IF NOT EXISTS app_flags (key TEXT PRIMARY KEY, value TEXT)`,
  `ALTER TABLE lists ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0`,
  // These two used to mark lists by name, and the re-seed below then deleted the
  // user's own along with the built-in ones, which are marked as they are made.
  unmarkOwnLists(
    "'JLPT N5 Kanji','JLPT N4 Kanji','JLPT N3 Kanji','JLPT N2 Kanji','JLPT N1 Kanji','Jouyou Grade 1','Jouyou Grade 2','Jouyou Grade 3','Jouyou Grade 4','Jouyou Grade 5','Jouyou Grade 6'",
  ),
  unmarkOwnLists("'JLPT N5 Words','JLPT N4 Words','JLPT N3 Words','JLPT N2 Words','JLPT N1 Words'"),
  `ALTER TABLE books ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS user_kanji_notes (literal TEXT PRIMARY KEY, mnemonic TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `ALTER TABLE user_kanji_notes ADD COLUMN keyword TEXT`,
  `CREATE TABLE IF NOT EXISTS practice_events (
    id TEXT PRIMARY KEY,
    entry_id INTEGER NOT NULL,
    kanji_literal TEXT,
    list_id TEXT,
    practice_mode TEXT NOT NULL,
    correct INTEGER NOT NULL,
    response_ms INTEGER,
    typed_answer TEXT,
    reviewed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_practice_events_entry ON practice_events(entry_id)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_events_list ON practice_events(list_id)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_events_date ON practice_events(reviewed_at)`,
  `CREATE TABLE IF NOT EXISTS confusion_pairs (
    id TEXT PRIMARY KEY,
    entry_id_a INTEGER NOT NULL,
    kanji_literal_a TEXT,
    entry_id_b INTEGER NOT NULL,
    kanji_literal_b TEXT,
    confusion_type TEXT NOT NULL,
    confusion_count INTEGER NOT NULL DEFAULT 1,
    last_confused_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_confusion_pairs_unique ON confusion_pairs(entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b, confusion_type)`,
  `CREATE INDEX IF NOT EXISTS idx_confusion_pairs_entry ON confusion_pairs(entry_id_a)`,
  `ALTER TABLE practice_events ADD COLUMN session_id TEXT`,
  `CREATE TABLE IF NOT EXISTS practice_sessions (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, list_id TEXT, practice_mode TEXT NOT NULL, started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL, total_items INTEGER NOT NULL, correct_count INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_sessions_list ON practice_sessions(list_id)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_sessions_date ON practice_sessions(started_at)`,
  // Re-seed default lists: delete stale defaults and clear flags so seedDefaultListsIfNeeded re-creates them
  `DELETE FROM srs_cards WHERE list_id IN (SELECT id FROM lists WHERE ${OLD_BUILT_IN_LISTS})`,
  `DELETE FROM lists WHERE ${OLD_BUILT_IN_LISTS}`,
  `DELETE FROM app_flags WHERE key IN ('default_lists_seeded', 'default_vocab_lists_seeded', 'rtk_lessons_seeded')`,
  `ALTER TABLE practice_events ADD COLUMN assisted INTEGER DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS confusion_events (
    id TEXT PRIMARY KEY,
    entry_id_a INTEGER NOT NULL,
    kanji_literal_a TEXT,
    entry_id_b INTEGER NOT NULL,
    kanji_literal_b TEXT,
    confusion_type TEXT NOT NULL,
    list_id TEXT,
    practice_mode TEXT,
    confused_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_confusion_events_date ON confusion_events(confused_at)`,
  `ALTER TABLE books ADD COLUMN char_offset INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE books ADD COLUMN total_chars INTEGER NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS game_scores (id TEXT PRIMARY KEY, list_id TEXT NOT NULL, game_type TEXT NOT NULL, game_mode TEXT NOT NULL, speed_preset TEXT NOT NULL, score INTEGER NOT NULL, matches_made INTEGER NOT NULL, triples_made INTEGER NOT NULL, max_combo INTEGER NOT NULL, accuracy INTEGER NOT NULL, duration_ms INTEGER NOT NULL, played_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_game_scores_list ON game_scores(list_id, game_type)`,
  // --- Cloud sync schema migrations ---
  // Add updated_at to tables missing it
  `ALTER TABLE list_entries ADD COLUMN updated_at TEXT DEFAULT NULL`,
  `ALTER TABLE app_flags ADD COLUMN updated_at TEXT DEFAULT NULL`,
  `ALTER TABLE confusion_pairs ADD COLUMN updated_at TEXT DEFAULT NULL`,
  // Backfill updated_at
  DATE_LIST_ENTRIES,
  `UPDATE app_flags SET updated_at = datetime('now') WHERE updated_at IS NULL`,
  DATE_CONFUSION_PAIRS,
  // Add deleted_at to mutable tables
  `ALTER TABLE lists ADD COLUMN deleted_at TEXT DEFAULT NULL`,
  `ALTER TABLE list_entries ADD COLUMN deleted_at TEXT DEFAULT NULL`,
  `ALTER TABLE srs_cards ADD COLUMN deleted_at TEXT DEFAULT NULL`,
  `ALTER TABLE books ADD COLUMN deleted_at TEXT DEFAULT NULL`,
  `ALTER TABLE user_kanji_notes ADD COLUMN deleted_at TEXT DEFAULT NULL`,
  `ALTER TABLE confusion_pairs ADD COLUMN deleted_at TEXT DEFAULT NULL`,
  // Sync tracking table
  `CREATE TABLE IF NOT EXISTS sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // Delta query indexes
  `CREATE INDEX IF NOT EXISTS idx_lists_updated ON lists(updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_list_entries_updated ON list_entries(updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_srs_cards_updated ON srs_cards(updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_books_updated ON books(updated_at)`,
  // Clean up orphaned list_entries from non-idempotent migration re-runs (FKs off → no cascade)
  `DELETE FROM list_entries WHERE list_id NOT IN (SELECT id FROM lists)`,
  // Review marks table for "Mark for Review" feature
  `CREATE TABLE IF NOT EXISTS review_marks (
    id TEXT PRIMARY KEY,
    entry_id INTEGER NOT NULL,
    kanji_literal TEXT DEFAULT NULL,
    list_id TEXT DEFAULT NULL,
    marked_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_review_marks_date ON review_marks(marked_at)`,
  `CREATE INDEX IF NOT EXISTS idx_review_marks_entry_day ON review_marks(entry_id, kanji_literal, marked_at)`,
  `ALTER TABLE books ADD COLUMN saved INTEGER NOT NULL DEFAULT 1`,
  // Learning steps for FSRS
  `ALTER TABLE lists ADD COLUMN learning_steps TEXT DEFAULT NULL`,
  `ALTER TABLE lists ADD COLUMN relearning_steps TEXT DEFAULT NULL`,
  `ALTER TABLE srs_cards ADD COLUMN learning_steps INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE books ADD COLUMN source_url TEXT DEFAULT NULL`,
  `ALTER TABLE books ADD COLUMN image_url TEXT DEFAULT NULL`,
  `ALTER TABLE books ADD COLUMN read_complete INTEGER NOT NULL DEFAULT 0`,
  // Personal primitive↔word co-occurrence index for the semantic auto-linker.
  // Local-only + rebuildable from user_kanji_notes, so it is NOT synced.
  `CREATE TABLE IF NOT EXISTS primitive_note_assoc (
    literal TEXT NOT NULL,
    word TEXT NOT NULL,
    target TEXT NOT NULL,
    PRIMARY KEY (literal, word, target)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pna_word ON primitive_note_assoc(word)`,
  // Explicit per-list ordering. Each device ranks its own rows, and leaves their
  // `updated_at` alone: moved on, a device back after months would win over every
  // removal and reordering made on the others since.
  `ALTER TABLE list_entries ADD COLUMN position INTEGER`,
  BACKFILL_LIST_POSITIONS,
  `CREATE INDEX IF NOT EXISTS idx_list_entries_list_position ON list_entries(list_id, position)`,
  // A reading the reader pins over one kanji run, for one book. `reading` is
  // the rt text, and '' is a pin meaning "no furigana here". No FK to books:
  // sync pulls tables in MUTABLE_TABLES order and a pin must survive a
  // soft-deleted book. `id` is derived from (book_id, surface) by
  // lib/furigana-pins.ts so two devices cannot make two rows for one pin.
  `CREATE TABLE IF NOT EXISTS furigana_pins (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    surface TEXT NOT NULL,
    reading TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_furigana_pins_book ON furigana_pins(book_id)`,
  `CREATE INDEX IF NOT EXISTS idx_furigana_pins_updated ON furigana_pins(updated_at)`,
  // One row per node of a course path (lib/rtk-course.ts): `unit` is the RTK
  // lesson, `node` its 0-based five-frame slice, `crown` 0..3. `id` is derived
  // from (course, unit, node) so two devices cannot make two rows for one node.
  `CREATE TABLE IF NOT EXISTS course_progress (
    id TEXT PRIMARY KEY,
    course TEXT NOT NULL,
    unit INTEGER NOT NULL,
    node INTEGER NOT NULL,
    crown INTEGER NOT NULL DEFAULT 0,
    first_seen_at TEXT,
    cracked_at TEXT,
    updated_at TEXT NOT NULL,
    deleted_at TEXT DEFAULT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_course_progress_lookup ON course_progress(course, unit, node)`,
  // Named `_updated` deliberately: isRemoteRelevant in db/sync-engine.ts ships
  // only indexes whose name contains it, and delta sync needs this one remotely.
  `CREATE INDEX IF NOT EXISTS idx_course_progress_updated ON course_progress(updated_at)`,
  // Ask a kanji card by blanking the keyword out of the learner's own story
  // (lib/rtk-cloze.ts) instead of showing the character.
  `ALTER TABLE lists ADD COLUMN mnemonic_cloze INTEGER NOT NULL DEFAULT 0`,
  // Whether a simple-SRS card is recovering from a lapse RIGHT NOW. The halved
  // re-graduation used `lapses > 0`, a lifetime counter, so every pass after a
  // card's first failure halved its interval and the card ratcheted down to the
  // 8-hour floor and never left the daily queue again.
  `ALTER TABLE srs_cards ADD COLUMN simple_relearning INTEGER DEFAULT 0`,
  // Cards sitting in a lapse when this lands are relearning by definition.
  //
  // `updated_at` is deliberately NOT touched. Every device runs this same
  // statement over its own rows, so the backfill does not need to travel — and
  // bumping the timestamp would make a device that has not been opened in
  // months the newest writer of every lapsed card, so `sync` would skip the
  // remote row (`localTs >= remoteTs`) and push stale values over reviews done
  // elsewhere. The soft-delete guard is here for the same reason: a bumped row
  // would win and push its `deleted_at = NULL` back, resurrecting the card.
  `UPDATE srs_cards SET simple_relearning = 1
     WHERE simple_stage = 0 AND lapses > 0 AND deleted_at IS NULL`,
  // How many correct answers in a row a learning card has. It lived in a React
  // ref, so it died with the screen: a card answered twice and left was back to
  // zero, and with `simple_n = 0` it stayed due forever. Nullable because a
  // restore from a backup that predates the column binds an explicit NULL for
  // it — `INSERT OR REPLACE` does NOT fall back to the column default for a
  // named NULL, so NOT NULL here would fail the whole restore.
  `ALTER TABLE srs_cards ADD COLUMN simple_run INTEGER DEFAULT 0`,
  // How many unseen cards a simple-SRS session may introduce. The session used
  // to load the whole list at once, so an 8,000-word list put 8,000 cards in
  // front of the learner, none of them could reach the three correct answers a
  // card needs, and the same queue came back every day. Midori, which this
  // engine clones, mixes in about ten.
  `ALTER TABLE lists ADD COLUMN new_per_session INTEGER DEFAULT 10`,
  // Every table whose rows the sync takes by their date. A new one needs its own.
  dateAfterFutureOne("lists"),
  dateAfterFutureOne("list_entries"),
  dateAfterFutureOne("srs_cards"),
  dateAfterFutureOne("books"),
  dateAfterFutureOne("user_kanji_notes", "literal"),
  dateAfterFutureOne("furigana_pins"),
  dateAfterFutureOne("confusion_pairs"),
  dateAfterFutureOne("course_progress"),
  // The leeches of a list need each answer to its cards, and find them in here without a
  // look at the reviews themselves.
  `CREATE INDEX IF NOT EXISTS idx_review_logs_card_answer ON review_logs(card_id, reviewed_at, rating)`,
  // The clock that an answer's study day goes by. See "The day of an answer" in docs/ARCHITECTURE.md.
  `ALTER TABLE practice_events ADD COLUMN day_shift INTEGER`,
  `ALTER TABLE confusion_events ADD COLUMN day_shift INTEGER`,
  // What the user has changed in the built-in lists, for the cloud (db/built-in-lists.ts). Not in
  // `lists`, of which builds before the compare take every newer row, and with it a place that
  // counts words in another order. `words` are those up to the place, as JSON.
  `CREATE TABLE IF NOT EXISTS built_in_lists (
    id TEXT PRIMARY KEY,
    place INTEGER NOT NULL DEFAULT 0,
    words TEXT,
    settings TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,
  dateAfterFutureOne("built_in_lists"),

  // All that the library shows of a book. The table has most of it behind the texts, which
  // SQLite would go through to get there, for every book each time the library is opened.
  `CREATE INDEX IF NOT EXISTS idx_books_library ON books(
    deleted_at, saved, source, is_default, id, title, author, aozora_id, source_id, char_offset,
    total_chars, font_size, created_at, updated_at, last_read_at, source_url, image_url, read_complete)`,

  // The streak goes from one day to the next by this, instead of through all answers.
  `CREATE INDEX IF NOT EXISTS idx_practice_events_clock ON practice_events(day_shift, reviewed_at)`,
  `CREATE INDEX IF NOT EXISTS idx_practice_events_session ON practice_events(session_id)`,
  "DROP INDEX IF EXISTS idx_list_entries_list",
  "DROP INDEX IF EXISTS idx_review_logs_card",

  // The study days of a session, for devices without its answers. See lib/session-days.ts.
  `ALTER TABLE practice_sessions ADD COLUMN days TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_practice_sessions_session ON practice_sessions(session_id)`,
];

/**
 * Whether every migration has run. On a phone one can wait for the next launch, and until
 * then words can lack a date and a list of the user's own be marked as built in.
 */
export async function isUpToDate(db: Pick<WrappedUserDb, "getFirstAsync">): Promise<boolean> {
  const row = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
  return (row?.user_version ?? 0) >= USER_DB_MIGRATIONS.length;
}

const NOT_BUILT_IN = "list_id NOT IN (SELECT id FROM lists WHERE is_default = 1)";

/**
 * Words and pairs that were never sent, as the step that dates them was skipped long ago.
 * Built-in words have no date either, but are never sent.
 */
export const FIND_UNDATED_ROWS = `SELECT 1 FROM confusion_pairs WHERE updated_at IS NULL
  UNION ALL SELECT 1 FROM list_entries WHERE updated_at IS NULL AND ${NOT_BUILT_IN} LIMIT 1`;
export const DATE_UNDATED_ROWS = [DATE_CONFUSION_PAIRS, `${DATE_LIST_ENTRIES} AND ${NOT_BUILT_IN}`];

/** The index that a migration drops, if it does so. */
export const indexDroppedBy = (sql: string): string | undefined =>
  /^\s*DROP INDEX IF EXISTS (\w+)/i.exec(sql)?.[1];

/** What a migration adds, as `table`, `index`, `trigger` or `table.column`. Null if it changes rows. */
export function partAddedBy(sql: string): string | null {
  const column = /^\s*ALTER TABLE (\w+) ADD COLUMN (\w+)/i.exec(sql);
  if (column) return `${column[1]}.${column[2]}`;
  return (
    /^\s*CREATE (?:UNIQUE )?(?:TABLE|INDEX|TRIGGER) IF NOT EXISTS (\w+)/i.exec(sql)?.[1] ?? null
  );
}

/** Whether a step only makes queries faster. To make an index can need room, or fail on a damaged text. */
export const isForSpeed = (sql: string) => /^\s*(CREATE|DROP) INDEX\b/i.test(sql);

// The repair of already-ratcheted intervals is deliberately NOT here. It is
// keyed to an `app_flags` row rather than `PRAGMA user_version`, and the flag is
// only written once the device has seen a simple-SRS deck — a fresh install
// would otherwise spend its one run on an empty table and never repair the deck
// that arrives on the next sync. See `db/simple-repair.ts`.
