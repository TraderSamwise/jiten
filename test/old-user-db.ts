/**
 * The user database as an older release left it. Every release ran a prefix of
 * today's migrations, so its schema is that prefix; the rows are filled in by
 * whichever columns it had.
 */
import Database from "better-sqlite3";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";

/** How many migrations each schema released before today's had. */
export const RELEASES = [
  9, 15, 16, 17, 18, 21, 23, 24, 25, 27, 31, 34, 35, 36, 37, 38, 45, 49, 52, 53, 55, 57, 59, 76, 77,
  80, 81, 84, 85, 86, 87, 89, 92, 95, 98, 99, 103, 111, 112,
];
/** From here on a release recorded how far it had come. Before, it ran them all at every launch. */
const FIRST_VERSIONED = 77;
/** The release after it gave the built-in lists and the starter book fixed ids. */
const FIRST_WITH_FIXED_IDS = 80;

export type Platform = "native" | "web";
type Row = Record<string, unknown>;

export const day = (n: number) => new Date(Date.UTC(2026, 1, 8 + n)).toISOString();

export function insert(db: Database.Database, table: string, row: Row) {
  const columns = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).pluck().all();
  const names = Object.keys(row).filter((name) => columns.includes(name));
  if (names.length === 0) return;
  db.prepare(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).run(names.map((name) => row[name]));
}

export function oldUserDb(release: number, platform: Platform = "native"): Database.Database {
  const db = new Database(":memory:");
  // Web had foreign keys off until migrations were counted.
  db.pragma(`foreign_keys = ${platform === "native" || release >= FIRST_VERSIONED ? "ON" : "OFF"}`);
  for (const sql of USER_DB_MIGRATIONS.slice(0, release)) db.exec(sql);
  if (release >= FIRST_VERSIONED) db.pragma(`user_version = ${release}`);
  return db;
}

export const card = (id: string, list_id: string, more: Row = {}): Row => ({
  id,
  entry_id: 1,
  list_id,
  due: day(9),
  stability: 3,
  difficulty: 4,
  elapsed_days: 1,
  scheduled_days: 3,
  reps: 4,
  lapses: 1,
  state: 2,
  last_review: day(6),
  created_at: day(1),
  updated_at: day(6),
  ...more,
});

/** One of everything a user of that release could have. */
export function fill(db: Database.Database, release: number, platform: Platform = "native") {
  const at = { created_at: day(1), updated_at: day(2) };
  insert(db, "lists", { id: "mine", name: "My words", study_position: 3, configured: 1, ...at });
  // Not a built-in list, though it is called like one.
  insert(db, "lists", {
    id: "own",
    name: "JLPT N5 Words",
    configured: 1,
    // Launches of these releases marked it by its name.
    is_default: release >= 35 && release < FIRST_VERSIONED ? 1 : 0,
    ...at,
  });
  // An import dates many words alike, and its ids are random.
  for (const [i, id] of ["z", "b", "m"].entries())
    insert(db, "list_entries", {
      id,
      list_id: "mine",
      entry_id: i + 1,
      added_at: day(1),
      updated_at: day(1),
      position: i,
    });
  insert(db, "list_entries", {
    id: "own-word",
    list_id: "own",
    entry_id: 1,
    added_at: day(1),
    updated_at: day(1),
    position: 0,
  });
  insert(db, "srs_cards", card("fsrs", "mine"));
  insert(db, "srs_cards", card("simple", "mine", { simple_stage: 1, simple_interval: 9 }));
  insert(db, "srs_cards", card("own-card", "own"));
  if (platform === "web" && release < FIRST_VERSIONED)
    insert(db, "srs_cards", card("orphan", "a list deleted while foreign keys were off"));
  for (const card_id of ["fsrs", "own-card"])
    insert(db, "review_logs", {
      id: `review of ${card_id}`,
      card_id,
      rating: 3,
      state: 2,
      due: day(3),
      stability: 1,
      difficulty: 1,
      elapsed_days: 1,
      scheduled_days: 1,
      reviewed_at: day(6),
    });
  insert(db, "books", {
    id: "book",
    title: "こころ",
    source: "import",
    raw_content: "あ".repeat(1000),
    ...(release < 57 ? { scroll_position: 0.5 } : { char_offset: 500, total_chars: 1000 }),
    last_read_at: day(3),
    ...at,
  });
  insert(db, "user_kanji_notes", {
    literal: "水",
    mnemonic: "a story",
    keyword: "water",
    updated_at: day(2),
  });
  insert(db, "practice_events", {
    id: "answer",
    entry_id: 1,
    practice_mode: "typing",
    correct: 1,
    reviewed_at: day(3),
  });
  insert(db, "practice_sessions", {
    id: "session",
    session_id: "s",
    practice_mode: "typing",
    started_at: day(3),
    duration_ms: 5,
    total_items: 5,
    correct_count: 5,
  });
  const pair = { entry_id_a: 1, entry_id_b: 2, confusion_type: "visual" };
  insert(db, "confusion_pairs", {
    id: "pair",
    ...pair,
    confusion_count: 3,
    last_confused_at: day(3),
    ...at,
  });
  insert(db, "confusion_events", { id: "confused", ...pair, confused_at: day(3) });
  insert(db, "game_scores", {
    id: "game",
    list_id: "mine",
    game_type: "connect",
    game_mode: "zen",
    speed_preset: "slow",
    score: 1,
    matches_made: 1,
    triples_made: 1,
    max_combo: 1,
    accuracy: 1,
    duration_ms: 1,
    played_at: day(3),
  });
  insert(db, "furigana_pins", { id: "pin", book_id: "book", surface: "日", reading: "ひ", ...at });
  insert(db, "course_progress", { id: "node", course: "rtk", unit: 1, node: 0, crown: 2, ...at });
  if (release >= 34) fillBuiltIn(db, release);
}

function fillBuiltIn(db: Database.Database, release: number) {
  const fixed = release >= FIRST_WITH_FIXED_IDS;
  const at = { created_at: day(0), updated_at: day(0) };
  for (const level of [5, 4]) {
    const list_id = fixed ? `default-jlpt-n${level}-kanji` : `random${level}`;
    insert(db, "lists", { id: list_id, name: `JLPT N${level} Kanji`, is_default: 1, ...at });
    insert(db, "list_entries", {
      id: `built-in ${level}`,
      list_id,
      entry_id: 0,
      kanji_literal: "日",
      added_at: day(0),
      position: 0,
    });
    insert(db, "srs_cards", card(`built-in ${level}`, list_id, { kanji_literal: "日" }));
  }
  // The starter book came two releases later.
  if (release >= 36)
    insert(db, "books", {
      id: fixed ? "default-yume-juuya" : "random",
      title: "夢十夜",
      raw_content: "text",
      is_default: 1,
      ...at,
    });
  if (fixed) insert(db, "app_flags", { key: "default_ids_migrated", value: "1" });
}
