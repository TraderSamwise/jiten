import { cardsIn, singleList } from "./list-scope";
import { writeForSure } from "@/db/sync-local";
import type { WrappedUserDb } from "@/db/user-db";
import type { CardFace, FlashcardMode } from "@/db/types";
import { parseFaces } from "./card-faces";
import { resolveNewPerSession } from "@/stores/simple-srs";
import { validSteps } from "./learning-steps";
import { countStudied } from "./study-place";
import { getUserDrizzle } from "@/db/drizzle";

// ─── Export file schema ───

export type JitenExportEntry =
  | { entryId: number; addedAt: string }
  | { kanjiLiteral: string; addedAt: string };

export interface JitenExportFile {
  format: "jiten-list-v1" | "jiten-list-v2";
  exportedAt: string;

  list: {
    name: string;
    description: string | null;
    flashcardMode: FlashcardMode;
    frontFaces: CardFace[];
    backFaces: CardFace[];
    autoPlayAudio: boolean;
    /** Unseen cards a simple-SRS session introduces; absent means the default. */
    newPerSession?: number | null;
    // The rest is absent in files from before it was exported.
    confusionDetection?: boolean;
    voiceMode?: boolean;
    typingMode?: boolean;
    mnemonicCloze?: boolean;
    disableFlipAnimation?: boolean;
    disableSwipeAnimation?: boolean;
    learningSteps?: string[] | null;
    relearningSteps?: string[] | null;
  };

  entries: JitenExportEntry[];

  studyHistory?: {
    studyPosition: number;
    srsCards?: {
      entryId: number;
      kanjiLiteral?: string;
      due: string;
      stability: number;
      difficulty: number;
      elapsedDays: number;
      scheduledDays: number;
      reps: number;
      lapses: number;
      state: number;
      lastReview: string | null;
      /** How far through the learning steps. Absent in older files. */
      learningSteps?: number;
      frontMode: string;
      backMode: string;
      createdAt: string;
      updatedAt: string;
      reviewLogs: {
        rating: number;
        state: number;
        due: string;
        stability: number;
        difficulty: number;
        elapsedDays: number;
        scheduledDays: number;
        reviewedAt: string;
      }[];
    }[];
  };

  /** Not in a file: of how many words the progress in it cannot be read. */
  unreadableCards?: number;

  simpleSrsData?: {
    studyPosition: number;
    cards: {
      entryId: number;
      kanjiLiteral?: string;
      stage: number;
      n: number;
      interval: number;
      /** 1 while the card is recovering from a lapse. Absent in older payloads. */
      relearning?: number;
      /** Correct answers in a row so far. Absent in older payloads. */
      run?: number;
    }[];
  };
}

// ─── Export ───

/** Three bytes a character at most, so within the 255 that file systems allow. */
export function listExportFilename(listName: string): string {
  return `${listName.replace(/[^a-zA-Z0-9_\-\u3000-\u9fff]/g, "_").slice(0, 80)}.jiten`;
}

export async function buildListExport(
  userDb: WrappedUserDb,
  listId: string,
  includeStudyHistory: boolean,
): Promise<JitenExportFile> {
  const listRow = await userDb.getFirstAsync<any>("SELECT * FROM lists WHERE id = ?", [listId]);
  if (!listRow) throw new Error("List not found");

  const rawFront = listRow.front_faces ?? listRow.frontFaces;
  const rawBack = listRow.back_faces ?? listRow.backFaces;
  const frontFaces: CardFace[] = parseFaces(rawFront, ["kanji"]);
  const backFaces: CardFace[] = parseFaces(rawBack, ["english"]);

  const flashcardMode = listRow.flashcard_mode ?? listRow.flashcardMode ?? "add_order";

  const result: JitenExportFile = {
    format: "jiten-list-v2",
    exportedAt: new Date().toISOString(),
    list: {
      name: listRow.name,
      description: listRow.description ?? null,
      flashcardMode,
      frontFaces,
      backFaces,
      autoPlayAudio: Boolean(listRow.auto_play_audio ?? listRow.autoPlayAudio ?? 0),
      newPerSession: listRow.new_per_session ?? listRow.newPerSession ?? null,
      confusionDetection: listRow.confusion_detection !== 0,
      voiceMode: Boolean(listRow.voice_mode),
      typingMode: Boolean(listRow.typing_mode),
      mnemonicCloze: Boolean(listRow.mnemonic_cloze),
      disableFlipAnimation: Boolean(listRow.disable_flip_animation),
      disableSwipeAnimation: Boolean(listRow.disable_swipe_animation),
      learningSteps: validSteps(listRow.learning_steps),
      relearningSteps: validSteps(listRow.relearning_steps),
    },
    entries: [],
  };

  const entryRows = await userDb.getAllAsync<{
    entry_id: number;
    kanji_literal: string | null;
    added_at: string;
  }>(
    "SELECT entry_id, kanji_literal, added_at FROM list_entries WHERE list_id = ? AND deleted_at IS NULL ORDER BY position ASC, added_at ASC, id ASC",
    [listId],
  );
  result.entries = entryRows.map((r) => {
    if (r.kanji_literal != null) {
      return { kanjiLiteral: r.kanji_literal, addedAt: r.added_at };
    }
    return { entryId: r.entry_id, addedAt: r.added_at };
  });

  if (includeStudyHistory) {
    const studyPosition = await countStudied(getUserDrizzle(userDb), listId);
    const inList = cardsIn(singleList(listId));

    if (flashcardMode === "simple_srs") {
      // Export simple SRS data
      const srsRows = await userDb.getAllAsync<any>(
        `SELECT entry_id, kanji_literal, simple_stage, simple_n, simple_interval, simple_relearning, simple_run FROM srs_cards WHERE ${inList.clause} AND simple_stage IS NOT NULL AND deleted_at IS NULL`,
        inList.args,
      );

      result.simpleSrsData = {
        studyPosition,
        cards: srsRows.map((card: any) => {
          const base: any = {
            entryId: card.entry_id,
            stage: card.simple_stage,
            n: card.simple_n,
            interval: card.simple_interval,
            // A card shared mid-lapse owes its halving on the other side too.
            relearning: card.simple_relearning ?? 0,
            run: card.simple_run ?? 0,
          };
          if (card.kanji_literal != null) base.kanjiLiteral = card.kanji_literal;
          return base;
        }),
      };
    } else {
      // Export FSRS data
      const srsRows = await userDb.getAllAsync<any>(
        `SELECT * FROM srs_cards WHERE ${inList.clause} AND deleted_at IS NULL`,
        inList.args,
      );

      const logRows = await userDb.getAllAsync<any>(
        `SELECT card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days,
           reviewed_at
         FROM review_logs
         WHERE card_id IN (SELECT id FROM srs_cards WHERE ${inList.clause} AND deleted_at IS NULL)
         ORDER BY card_id, reviewed_at, rowid`,
        inList.args,
      );
      const logsOf = new Map<string, any[]>(srsRows.map((card) => [card.id, []]));
      for (const log of logRows) logsOf.get(log.card_id)?.push(log);

      const srsCards = [];
      for (const card of srsRows) {
        const srsCard: any = {
          entryId: card.entry_id,
          due: card.due,
          stability: card.stability,
          difficulty: card.difficulty,
          elapsedDays: card.elapsed_days,
          scheduledDays: card.scheduled_days,
          reps: card.reps,
          lapses: card.lapses,
          state: card.state,
          lastReview: card.last_review ?? null,
          learningSteps: card.learning_steps,
          frontMode: card.front_mode,
          backMode: card.back_mode,
          createdAt: card.created_at,
          updatedAt: card.updated_at,
          reviewLogs: logsOf.get(card.id)!.map((log: any) => ({
            rating: log.rating,
            state: log.state,
            due: log.due,
            stability: log.stability,
            difficulty: log.difficulty,
            elapsedDays: log.elapsed_days,
            scheduledDays: log.scheduled_days,
            reviewedAt: log.reviewed_at,
          })),
        };
        if (card.kanji_literal != null) srsCard.kanjiLiteral = card.kanji_literal;
        srsCards.push(srsCard);
      }

      result.studyHistory = { studyPosition, srsCards };
    }
  }

  return result;
}

// ─── Parse / validate ───

const FLASHCARD_MODES: readonly unknown[] = [
  "add_order",
  "simple_srs",
  "srs",
] satisfies FlashcardMode[];

function entryKey(of: { entryId?: number; kanjiLiteral?: string | null }): string {
  return of.kanjiLiteral ? `k:${of.kanjiLiteral}` : `e:${of.entryId}`;
}

/**
 * Older builds exported removed words with their cards, so a word added again
 * has two. The one with more reviews is kept, or else the later one: simple SRS
 * cards do not count theirs.
 */
function oneCardPerWord<T extends { entryId: number; kanjiLiteral?: string; reps?: number }>(
  cards: T[],
): T[] {
  const kept = new Map<string, T>();
  for (const card of cards) {
    const other = kept.get(entryKey(card));
    if (!other || (card.reps ?? 0) >= (other.reps ?? 0)) kept.set(entryKey(card), card);
  }
  return [...kept.values()];
}

/** Null if it names neither a word nor a kanji. */
function readEntry(raw: any, now: string): JitenExportEntry | null {
  const addedAt = typeof raw?.addedAt === "string" && raw.addedAt ? raw.addedAt : now;
  if (typeof raw?.kanjiLiteral === "string" && raw.kanjiLiteral) {
    return { kanjiLiteral: raw.kanjiLiteral, addedAt };
  }
  return Number.isSafeInteger(raw?.entryId) ? { entryId: raw.entryId, addedAt } : null;
}

type FsrsCard = NonNullable<NonNullable<JitenExportFile["studyHistory"]>["srsCards"]>[number];
type SimpleCard = NonNullable<JitenExportFile["simpleSrsData"]>["cards"][number];

const isCount = (value: unknown) => Number.isFinite(value) && (value as number) >= 0;
const isOneOf = (values: unknown[], value: unknown) => values.includes(value);

/** As the app writes it, as queries compare dates as text. Null for what is none. */
function readDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value))
    return Number.isNaN(Date.parse(value)) ? null : value;
  // SQLite's own way to write a time, which is that of Greenwich.
  const time = Date.parse(value.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/, "$1T$2Z"));
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** The word or kanji of a card, as its two fields, or null. */
function readWord(card: any): { entryId: number; kanjiLiteral?: string } | null {
  if (card?.kanjiLiteral && typeof card.kanjiLiteral === "string")
    return {
      entryId: Number.isSafeInteger(card.entryId) ? card.entryId : 0,
      kanjiLiteral: card.kanjiLiteral,
    };
  return !card?.kanjiLiteral && Number.isSafeInteger(card?.entryId)
    ? { entryId: card.entryId }
    : null;
}

/** What a card and a review have in common. */
function readSchedule(it: any) {
  const due = readDate(it?.due);
  // A clock that was set back has made the days since the last review negative in older builds.
  const elapsedDays = Number.isFinite(it?.elapsedDays) ? Math.max(0, it.elapsedDays) : null;
  const isRead =
    due !== null &&
    elapsedDays !== null &&
    isOneOf([0, 1, 2, 3], it.state) &&
    [it.stability, it.difficulty, it.scheduledDays].every(isCount);
  return isRead ? { due, elapsedDays } : null;
}

function readLog(log: any): FsrsCard["reviewLogs"][number] | null {
  const [schedule, reviewedAt] = [readSchedule(log), readDate(log?.reviewedAt)];
  return schedule && reviewedAt && isOneOf([1, 2, 3, 4], log.rating)
    ? { ...log, ...schedule, reviewedAt }
    : null;
}

/** Null if what it needs for its schedule cannot be read. The rest has what a new card has. */
function readFsrsCard(card: any): FsrsCard | null {
  const [word, schedule] = [readWord(card), readSchedule(card)];
  const lastReview = readDate(card?.lastReview);
  const hasCounts = [card?.reps, card?.lapses, card?.learningSteps ?? 0].every(isCount);
  if (!word || !schedule || !hasCounts || (card.lastReview != null && !lastReview)) return null;
  const { kanjiLiteral: _, ...rest } = card;
  const now = new Date().toISOString();
  return {
    ...rest,
    ...word,
    ...schedule,
    lastReview,
    frontMode: typeof card.frontMode === "string" ? card.frontMode : "kanji",
    backMode: typeof card.backMode === "string" ? card.backMode : "english",
    createdAt: readDate(card.createdAt) ?? now,
    updatedAt: readDate(card.updatedAt) ?? now,
    reviewLogs: Array.isArray(card.reviewLogs)
      ? card.reviewLogs.flatMap((log: unknown) => readLog(log) ?? [])
      : [],
  };
}

function readSimpleCard(card: any): SimpleCard | null {
  const word = readWord(card);
  const isRead =
    isOneOf([0, 1], card?.stage) &&
    [card.n, card.interval, card.relearning ?? 0, card.run ?? 0].every(isCount);
  if (!word || !isRead) return null;
  const { kanjiLiteral: _, ...rest } = card;
  return { ...rest, ...word };
}

/** The cards that can be read, one for each word, and how many cannot. */
function readCards<T extends FsrsCard | SimpleCard>(
  cards: unknown,
  read: (card: unknown) => T | null,
): [T[], number] {
  if (!Array.isArray(cards)) return [[], 0];
  const readable = cards.flatMap((card) => read(card) ?? []);
  return [oneCardPerWord(readable), cards.length - readable.length];
}

/** How many words of a list studied in order were passed. */
const readPlace = (history?: { studyPosition?: unknown }) =>
  Math.max(0, Math.trunc(Number(history?.studyPosition)) || 0);

const saysList = (json: string) => /[{,]\s*"format"\s*:\s*"jiten-list-v/.test(json);
/** As every backup begins. Not parsed for this, as one can be very large, or cut off. */
export const isBackup = (json: string) =>
  /^\uFEFF?\s*\{\s*"version"\s*:/.test(json) && !saysList(json);
/** Whether a file says that it is a list, or its name does. It can be damaged all the same. */
export const isListFile = (json: string, name: string) =>
  /\.jiten$/i.test(name) || (/^\uFEFF?\s*\{/.test(json) && saysList(json));

/**
 * The file as the import takes it. People edit these by hand: a word that cannot
 * be read is an error, not a word less, and one listed twice is taken once.
 */
export function parseListImport(json: string): JitenExportFile {
  if (isBackup(json))
    throw new Error("This is a backup, not a list. Restore it in Settings, with Import Data.");
  let data: any;
  try {
    // Some editors save a byte order mark, which JSON does not allow.
    data = JSON.parse(json.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("This is not a list from Jiten, or it is damaged.");
  }

  if (data?.format !== "jiten-list-v1" && data?.format !== "jiten-list-v2") {
    throw new Error("This is not a list from Jiten.");
  }
  if (typeof data.list?.name !== "string" || !data.list.name.trim()) {
    throw new Error("This list is damaged: it has no name.");
  }
  if (!Array.isArray(data.entries)) {
    throw new Error("This list is damaged: it has no words.");
  }

  const now = new Date().toISOString();
  const entries = new Map<string, JitenExportEntry>();
  data.entries.forEach((raw: unknown, i: number) => {
    const entry = readEntry(raw, now);
    if (!entry) throw new Error(`Entry ${i + 1} is neither a word nor a kanji`);
    if (!entries.has(entryKey(entry))) entries.set(entryKey(entry), entry);
  });

  const { studyHistory, simpleSrsData } = data;
  const studied = { studyPosition: readPlace(simpleSrsData ?? studyHistory) };
  const [cards, unread] = readCards(studyHistory?.srsCards, readFsrsCard);
  const [simpleCards, unreadSimple] = readCards(simpleSrsData?.cards, readSimpleCard);
  return {
    ...data,
    entries: [...entries.values()],
    studyHistory: studyHistory ? { ...studied, srsCards: cards } : undefined,
    simpleSrsData: simpleSrsData ? { ...studied, cards: simpleCards } : undefined,
    unreadableCards: unread + unreadSimple,
  };
}

// ─── Import ───

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 9);
}

function isKanjiEntry(entry: JitenExportEntry): entry is { kanjiLiteral: string; addedAt: string } {
  return "kanjiLiteral" in entry;
}

function stepsColumn(steps: unknown): string | null {
  const valid = validSteps(steps);
  return valid && JSON.stringify(valid);
}

export async function importListToDb(
  userDb: WrappedUserDb,
  data: JitenExportFile,
  importStudyHistory: boolean,
  onProgress?: (progress: number) => void,
): Promise<string> {
  const listId = generateId();
  const now = new Date().toISOString();

  const taken = new Set(
    (
      await userDb.getAllAsync<{ name: string }>("SELECT name FROM lists WHERE deleted_at IS NULL")
    ).map((list) => list.name),
  );
  let name = data.list.name;
  for (let copy = 1; taken.has(name); copy++) {
    name = `${data.list.name} (imported${copy > 1 ? ` ${copy}` : ""})`;
  }

  const hasStudyData = importStudyHistory && (data.studyHistory || data.simpleSrsData);
  const studyPosition = hasStudyData
    ? Math.min(
        data.entries.length,
        data.simpleSrsData?.studyPosition ?? data.studyHistory?.studyPosition ?? 0,
      )
    : 0;
  const configured = hasStudyData ? 1 : 0;

  // One transaction, for speed and so that a failed import leaves nothing.
  await writeForSure(userDb, async (tx) => {
    await tx.runAsync(
      `INSERT OR IGNORE INTO lists (id, name, description, flashcard_mode, front_faces, back_faces, study_position, configured, auto_play_audio, new_per_session,
         confusion_detection, voice_mode, typing_mode, mnemonic_cloze, disable_flip_animation,
         disable_swipe_animation, learning_steps, relearning_steps, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        listId,
        name,
        typeof data.list.description === "string" ? data.list.description : null,
        FLASHCARD_MODES.includes(data.list.flashcardMode) ? data.list.flashcardMode : "add_order",
        // A stranger's file: faces go through the same guard as any other read.
        JSON.stringify(parseFaces(data.list.frontFaces, ["kanji"])),
        JSON.stringify(parseFaces(data.list.backFaces, ["english"])),
        studyPosition,
        configured,
        data.list.autoPlayAudio ? 1 : 0,
        // A shared list carries its pace. A file that predates the column has no
        // value, and NULL is the meaningful state for that — the settings input
        // shows a placeholder rather than a number, and the list follows the
        // default if it ever changes — so it is not resolved to ten here.
        data.list.newPerSession == null ? null : resolveNewPerSession(data.list.newPerSession),
        data.list.confusionDetection === false ? 0 : 1,
        data.list.voiceMode ? 1 : 0,
        data.list.typingMode ? 1 : 0,
        data.list.mnemonicCloze ? 1 : 0,
        data.list.disableFlipAnimation ? 1 : 0,
        data.list.disableSwipeAnimation ? 1 : 0,
        stepsColumn(data.list.learningSteps),
        stepsColumn(data.list.relearningSteps),
        now,
        now,
      ],
    );

    // Insert entries
    const totalEntries = data.entries.length;
    for (let i = 0; i < totalEntries; i++) {
      const entry = data.entries[i];
      if (isKanjiEntry(entry)) {
        await tx.runAsync(
          "INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, position, updated_at) VALUES (?, ?, 0, ?, ?, ?, ?)",
          [generateId(), listId, entry.kanjiLiteral, entry.addedAt, i, now],
        );
      } else {
        await tx.runAsync(
          "INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, added_at, position, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          [generateId(), listId, entry.entryId, entry.addedAt, i, now],
        );
      }
      if (onProgress && i % 100 === 0) {
        onProgress(totalEntries > 0 ? i / totalEntries : 0);
      }
    }

    // Import simple SRS data
    if (importStudyHistory && data.simpleSrsData?.cards) {
      for (const card of data.simpleSrsData.cards) {
        const cardId = generateId();
        const kanjiLiteral = "kanjiLiteral" in card ? ((card as any).kanjiLiteral ?? null) : null;
        const entryId = kanjiLiteral != null ? 0 : card.entryId;
        await tx.runAsync(
          `INSERT OR IGNORE INTO srs_cards (id, entry_id, kanji_literal, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, front_mode, back_mode, simple_stage, simple_n, simple_interval, simple_relearning, simple_run, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            cardId,
            entryId,
            kanjiLiteral,
            listId,
            now, // due (placeholder for FSRS, not used in simple mode)
            0, // stability
            0, // difficulty
            0, // elapsed_days
            0, // scheduled_days
            0, // reps
            0, // lapses
            0, // state
            "kanji", // front_mode
            "english", // back_mode
            card.stage,
            card.n,
            card.interval,
            card.relearning ?? 0,
            card.run ?? 0,
            now,
            now,
          ],
        );
      }

      // Also create srs_cards for entries without SRS data (unseen cards)
      const srsEntryKeys = new Set(data.simpleSrsData.cards.map(entryKey));
      for (const entry of data.entries) {
        if (!srsEntryKeys.has(entryKey(entry))) {
          const kanjiLiteral = isKanjiEntry(entry) ? entry.kanjiLiteral : null;
          const entryId = isKanjiEntry(entry) ? 0 : entry.entryId;
          await tx.runAsync(
            `INSERT OR IGNORE INTO srs_cards (id, entry_id, kanji_literal, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, front_mode, back_mode, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              generateId(),
              entryId,
              kanjiLiteral,
              listId,
              now,
              0,
              0,
              0,
              0,
              0,
              0,
              0,
              "kanji",
              "english",
              now,
              now,
            ],
          );
        }
      }
    }

    // Import FSRS SRS data
    if (importStudyHistory && data.studyHistory?.srsCards) {
      for (const card of data.studyHistory.srsCards) {
        const cardId = generateId();
        const kanjiLiteral = card.kanjiLiteral ?? null;
        const entryId = kanjiLiteral != null ? 0 : card.entryId;
        const { changes } = await tx.runAsync(
          `INSERT OR IGNORE INTO srs_cards (id, entry_id, kanji_literal, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review, learning_steps, front_mode, back_mode, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            cardId,
            entryId,
            kanjiLiteral,
            listId,
            card.due,
            card.stability,
            card.difficulty,
            card.elapsedDays,
            card.scheduledDays,
            card.reps,
            card.lapses,
            card.state,
            card.lastReview,
            card.learningSteps ?? 0,
            card.frontMode,
            card.backMode,
            card.createdAt,
            now, // the file's date is older than the last sync, so it would never be sent
          ],
        );
        // Skipped for lacking a value it must have, so its reviews have no card.
        if (changes === 0) continue;

        for (const log of card.reviewLogs ?? []) {
          await tx.runAsync(
            `INSERT OR IGNORE INTO review_logs (id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              generateId(),
              cardId,
              log.rating,
              log.state,
              log.due,
              log.stability,
              log.difficulty,
              log.elapsedDays,
              log.scheduledDays,
              log.reviewedAt,
            ],
          );
        }
      }
    }
  });
  onProgress?.(1);

  return listId;
}
