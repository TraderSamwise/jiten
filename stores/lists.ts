import { create } from "zustand";
import type { WrappedUserDb } from "@/db/user-db";
import type { WordList, ListItem } from "@/db/types";
import { parseFaces } from "@/lib/card-faces";
import { cardsIn, isListShown, isNotOfCourse, LISTS_WITH_CARDS } from "@/lib/list-scope";
import { RTK_REVIEW_LIST_ID } from "@/lib/rtk-review";
import { IS_BEGUN, readOrderProgress } from "@/lib/study-place";
import { getUserDrizzle } from "@/db/drizzle";
import { noteListChange, readBetweenChanges } from "@/stores/bookmark-changes";
import { isFeatureOn } from "@/stores/flags";
import type { SortMode } from "@/stores/list-sort";

type ListEntryRow = { entry_id: number; kanji_literal: string | null };

export interface ListScrollCache {
  scrollOffset: number;
  items: ListItem[];
  allRows: ListEntryRow[];
  loadedCount: number;
  sortMode: SortMode;
  /** The dictionary it was read from. */
  dictDb: unknown;
}

interface ListsState {
  lists: WordList[];
  listsLoaded: boolean;
  load: (userDb: WrappedUserDb) => Promise<void>;
  /** Only how far each list is studied, for a page that comes back into view. */
  loadProgress: (userDb: WrappedUserDb) => Promise<void>;
  setLists: (lists: WordList[]) => void;
  addList: (list: WordList) => void;
  removeList: (id: string) => void;
  updateList: (id: string, updates: Partial<WordList>) => void;
  scrollCache: Record<string, ListScrollCache>;
  setScrollCache: (listId: string, partial: Partial<ListScrollCache>) => void;
  getScrollCache: (listId: string) => ListScrollCache | undefined;
  clearScrollCache: (listId: string) => void;
}

type SrsProgress = { list_id: string; learned: number; learning: number };

interface StoredProgress {
  cards: Map<string, SrsProgress>;
  /** Words passed in the lists studied in order, as their pages count them. */
  inOrder: Map<string, number>;
}

async function readProgress(userDb: WrappedUserDb): Promise<StoredProgress> {
  // A card holds the schedules of both SRS modes, so only that of the list's mode is
  // counted. A lesson with no mode chosen yet is reviewed by the course, in FSRS.
  const cards = await userDb.getAllAsync<SrsProgress>(
    `SELECT c.list_id,
       SUM(CASE WHEN l.flashcard_mode = 'simple_srs' THEN c.simple_stage IS 1
         ELSE c.state = 2 END) as learned,
       SUM(CASE WHEN l.flashcard_mode = 'simple_srs' THEN c.simple_stage IS 0
         ELSE c.state IN (1, 3) END) as learning
     FROM srs_cards c JOIN lists l ON l.id = c.list_id
     WHERE ${cardsIn(LISTS_WITH_CARDS).clause} AND c.deleted_at IS NULL
     GROUP BY c.list_id`,
  );
  const begun = await userDb.getAllAsync<{ id: string }>(
    `SELECT id FROM lists WHERE flashcard_mode = 'add_order' AND configured = 1
       AND ${IS_BEGUN} AND deleted_at IS NULL`,
  );
  const inOrder = new Map<string, number>();
  for (const { id } of begun) {
    const { total, left } = await readOrderProgress(getUserDrizzle(userDb), id);
    inOrder.set(id, total - left);
  }
  return {
    cards: new Map(cards.map((row) => [row.list_id, row])),
    inOrder,
  };
}

function progressOf(list: WordList, { cards, inOrder }: StoredProgress) {
  const total = list.entryCount ?? 0;
  const inCards = cards.get(list.id);
  if (inCards) {
    const { learned, learning } = inCards;
    return { learned, learning, unlearned: Math.max(0, total - learned - learning) };
  }
  const learned = inOrder.get(list.id);
  if (!learned) return undefined;
  return { learned, learning: 0, unlearned: Math.max(0, total - learned) };
}

export function parseListRow(row: any): WordList {
  const rawFront = row.frontFaces ?? row.front_faces;
  const rawBack = row.backFaces ?? row.back_faces;
  return {
    ...row,
    configured: Boolean(row.configured ?? 0),
    flashcardMode: row.flashcardMode ?? row.flashcard_mode ?? "add_order",
    frontFaces: parseFaces(rawFront, ["kanji"]),
    backFaces: parseFaces(rawBack, ["english"]),
    studyPosition: row.studyPosition ?? row.study_position ?? 0,
    createdAt: row.createdAt ?? row.created_at,
    updatedAt: row.updatedAt ?? row.updated_at,
    autoPlayAudio: Boolean(row.autoPlayAudio ?? row.auto_play_audio ?? 0),
    confusionDetection: (row.confusionDetection ?? row.confusion_detection ?? 1) !== 0,
    voiceMode: Boolean(row.voiceMode ?? row.voice_mode ?? 0),
    typingMode: Boolean(row.typingMode ?? row.typing_mode ?? 0),
    mnemonicCloze: Boolean(row.mnemonicCloze ?? row.mnemonic_cloze ?? 0),
    newPerSession: row.newPerSession ?? row.new_per_session ?? null,
    disableFlipAnimation: Boolean(row.disableFlipAnimation ?? row.disable_flip_animation ?? 0),
    disableSwipeAnimation: Boolean(row.disableSwipeAnimation ?? row.disable_swipe_animation ?? 0),
    learningSteps: (() => {
      const raw = row.learningSteps ?? row.learning_steps;
      return typeof raw === "string" ? JSON.parse(raw) : (raw ?? null);
    })(),
    relearningSteps: (() => {
      const raw = row.relearningSteps ?? row.relearning_steps;
      return typeof raw === "string" ? JSON.parse(raw) : (raw ?? null);
    })(),
    isDefault: Boolean(row.isDefault ?? row.is_default ?? 0),
  };
}

/** One list with its counts, for a page that a link opened before the store has them all. */
export async function readList(userDb: WrappedUserDb, id: string): Promise<WordList | null> {
  const row = await userDb.getFirstAsync<object>(
    `SELECT l.*, COUNT(le.id) as entryCount, COUNT(le.kanji_literal) as kanjiCount
     FROM lists l LEFT JOIN list_entries le ON l.id = le.list_id AND le.deleted_at IS NULL
     WHERE l.id = ? AND l.deleted_at IS NULL GROUP BY l.id`,
    [id],
  );
  return row && parseListRow(row);
}

export const useListsStore = create<ListsState>((set, get) => ({
  lists: [],
  listsLoaded: false,
  load: (userDb) =>
    readBetweenChanges(
      async () => {
        // _smart_% (smart-review sub-lists) and _marked_% (marked-for-review temp
        // lists) are device-local ephemeral state surfaced only from their
        // entry-point screens; they never appear in the main list index.
        const rows = await userDb.getAllAsync<WordList>(
          `SELECT l.*, COUNT(le.id) as entryCount, COUNT(le.kanji_literal) as kanjiCount
       FROM lists l LEFT JOIN list_entries le ON l.id = le.list_id AND le.deleted_at IS NULL
       WHERE l.deleted_at IS NULL
         AND l.id NOT LIKE '\\_smart\\_%' ESCAPE '\\'
         AND l.id NOT LIKE '\\_marked\\_%' ESCAPE '\\'
         AND l.id <> '${RTK_REVIEW_LIST_ID}'
         AND ${isListShown("l.id")}
         ${isFeatureOn("rtk") ? "" : `AND ${isNotOfCourse("l.id")}`}
       GROUP BY l.id ORDER BY l.created_at DESC`,
        );
        return { rows, progress: await readProgress(userDb) };
      },
      ({ rows, progress }) => {
        const lists = rows.map(parseListRow);
        set({
          lists: lists.map((list) => ({ ...list, studyProgress: progressOf(list, progress) })),
          listsLoaded: true,
        });
      },
    ),
  loadProgress: (userDb) =>
    readBetweenChanges(
      () => readProgress(userDb),
      (progress) =>
        set(({ lists }) => ({
          lists: lists.map((list) => {
            const studyProgress = progressOf(list, progress);
            const { learned, learning, unlearned } = list.studyProgress ?? {};
            const isSame =
              studyProgress?.learned === learned &&
              studyProgress?.learning === learning &&
              studyProgress?.unlearned === unlearned;
            return isSame ? list : { ...list, studyProgress };
          }),
        })),
    ),
  setLists: (lists) => set({ lists, listsLoaded: true }),
  addList: (list) => {
    noteListChange();
    set(({ lists }) => {
      if (lists.some((l) => l.id === list.id)) return {};
      // Where `load()` has it too: the newest first.
      const older = lists.findIndex((l) => l.createdAt <= list.createdAt);
      const at = older < 0 ? lists.length : older;
      return { lists: [...lists.slice(0, at), list, ...lists.slice(at)] };
    });
  },
  removeList: (id) => {
    noteListChange();
    set((state) => ({ lists: state.lists.filter((l) => l.id !== id) }));
  },
  updateList: (id, updates) => {
    noteListChange();
    set((state) => ({
      lists: state.lists.map((l) => (l.id === id ? { ...l, ...updates } : l)),
    }));
  },
  scrollCache: {},
  setScrollCache: (listId, partial) =>
    set((state) => ({
      scrollCache: {
        ...state.scrollCache,
        [listId]: { ...state.scrollCache[listId], ...partial } as ListScrollCache,
      },
    })),
  getScrollCache: (listId) => get().scrollCache[listId],
  clearScrollCache: (listId) =>
    set((state) => {
      const { [listId]: _, ...rest } = state.scrollCache;
      return { scrollCache: rest };
    }),
}));
