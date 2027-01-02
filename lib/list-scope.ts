import { lessonListId } from "./rtk-graduate";
import { RTK_LESSON_COUNT } from "./rtk-course";
import { isFeatureOn } from "@/stores/flags";

/**
 * Which lists a study session draws its cards from.
 *
 * A session used to mean exactly one list, which is why reviewing RTK meant
 * opening 56 of them in turn. A scope lets one session cover a set of lists
 * while the cards stay where they are — the alternative, copying them into a
 * derived list the way `lib/smart-review.ts` does, would give 2,200 frames two
 * FSRS schedules each.
 */

export interface ListScope {
  /**
   * A literal, never built from a list id — ids are always bound as `args`.
   * Typed as a closed union so no caller can interpolate one in later.
   */
  readonly clause: "1" | "list_id = ?" | `list_id IN (${string})` | typeof WITHOUT_COURSE;
  readonly args: readonly string[];
  /** More than one list, so anything that writes back to "the list" is wrong. */
  readonly multi: boolean;
}

export function singleList(id: string): ListScope {
  return { clause: "list_id = ?", args: [id], multi: false };
}

/**
 * An exact set rather than a name pattern. A LIKE prefix looked simpler and was
 * worse: it sweeps up the list whose id IS the prefix, it is
 * ASCII-case-insensitive (so a restored `default-RTK-lesson-5` matches), and a
 * case-insensitive LIKE cannot use the index on `srs_cards.list_id`. A pattern
 * containing `_` has a fourth problem — it is a single-character wildcard —
 * which does not bite this prefix but would bite the next one.
 */
export function listSet(ids: readonly string[]): ListScope {
  if (ids.length === 0) throw new Error("a list scope needs at least one list");
  if (ids.length === 1) return singleList(ids[0]);
  const placeholders = ids.map(() => "?").join(", ");
  return { clause: `list_id IN (${placeholders})`, args: [...ids], multi: true };
}

export const SMART_PREFIX = "_smart_";

/** The list that a Smart Review of this one is studied as. */
export function smartListIdFor(sourceListId: string): string {
  return `${SMART_PREFIX}${sourceListId}`;
}

/** Of the course: its lessons, the list of its reviews, and a Smart Review of any of them. */
const COURSE_LIST = "default-rtk-";
export const isCourseList = (listId: string) => listId.includes(COURSE_LIST);
/** SQL, for a query on something with the id of a list, or null. */
export const isNotOfCourse = (listId: "l.id" | "list_id") =>
  `COALESCE(${listId}, '') NOT LIKE '%${COURSE_LIST}%'`;
/** Its drills are in no list. */
const WITHOUT_COURSE = `COALESCE(list_id, '') NOT LIKE '%${COURSE_LIST}%' AND NOT (list_id IS NULL
    AND COALESCE(practice_mode, '') LIKE 'rtk#_%' ESCAPE '#')` as const;

/**
 * Where the answers that count for a list are stored, or those of all lists. A Smart Review
 * stores them under a list of its own, and Marked for Review under that same one
 * (`listFlaggedIn()`), but they are answers to the words of this one. All lists are without
 * the course while that is off.
 */
export function answersOf(listId?: string | null): ListScope {
  if (listId) return listSet([listId, smartListIdFor(listId)]);
  return isFeatureOn("rtk") ? EVERY_LIST : { clause: WITHOUT_COURSE, args: [], multi: true };
}

/** SQL that tells words apart: every kanji has the entry id 0. */
const wordKey = (entryId: string, literal: string) =>
  `${entryId} || '/' || COALESCE(${literal}, '')`;
const WORD = wordKey("entry_id", "kanji_literal");

/**
 * Whether to show a list, for a query on `lists`. One deleted on one device and studied on
 * another since comes back, but its words do not. Deleting a list gives all its entries one
 * date, and removing its words one by one does not. Of a list of one word it cannot be told.
 */
export const isListShown = (id: "lists.id" | "l.id") => `(
  EXISTS (SELECT 1 FROM list_entries WHERE list_id = ${id} AND deleted_at IS NULL)
  OR (SELECT COUNT(DISTINCT deleted_at) <> 1 OR COUNT(DISTINCT ${WORD}) < 2
      FROM list_entries WHERE list_id = ${id}))`;

/** Whether a word is in a list now, by the columns it is given in. Binds the list's id. */
export const isWordIn = (entryId = "entry_id", literal = "kanji_literal") =>
  `${wordKey(entryId, literal)} IN (
     SELECT ${WORD} FROM list_entries WHERE list_id = ? AND deleted_at IS NULL)`;

export const EVERY_LIST: ListScope = { clause: "1", args: [], multi: true };

/** Those with a schedule. By their ids, so that `cardsIn()` reads only the words of these. */
export const SCHEDULED_LISTS: ListScope = {
  clause: `list_id IN (
    SELECT id FROM lists WHERE flashcard_mode IN ('srs', 'simple_srs') AND deleted_at IS NULL)`,
  args: [],
  multi: true,
};

/**
 * Those whose cards say how far they are studied. By their ids, so that `cardsIn()` reads only
 * the words of these. One with no mode chosen counts, as the course reviews its lessons so.
 */
export const LISTS_WITH_CARDS: ListScope = {
  clause: `list_id IN (
    SELECT id FROM lists WHERE (flashcard_mode != 'add_order' OR configured = 0)
      AND id IN (SELECT list_id FROM srs_cards))`,
  args: [],
  multi: true,
};

/**
 * The cards of these lists, for a query on `srs_cards`, without those of words that were
 * removed. Another device may have reviewed such a word since, and then its card lives on:
 * it keeps its progress, and is asked again once the word is back in the list. A word that
 * was never here does not count as removed. Nor does one of a built-in list, which goes only
 * along with its list, until that is made anew.
 */
export function cardsIn({ clause, args }: ListScope): { clause: string; args: string[] } {
  // One value: SQLite is slow to tell that several, each maybe null, are not in a set.
  const word = `list_id || '/' || ${WORD}`;
  return {
    clause: `${clause} AND ${word} NOT IN (
      SELECT ${word} FROM list_entries WHERE ${clause} AND list_id NOT LIKE 'default-%'
      GROUP BY 1 HAVING COUNT(deleted_at) = COUNT(*))`,
    args: [...args, ...args],
  };
}

/** The 56 lists the course graduates its frames into. */
export function rtkLessonListIds(): string[] {
  return Array.from({ length: RTK_LESSON_COUNT }, (_, i) => lessonListId(i + 1));
}

export function rtkReviewScope(): ListScope {
  return listSet(rtkLessonListIds());
}
