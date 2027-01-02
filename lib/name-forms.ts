/**
 * An entry of JMnedict can have several spellings and readings, 高木 and 髙木. Each pair of them is a row of `names`. The
 * first has the id of the entry, so that it is found by it in any version of the data, and each further one this much more.
 */
const NEXT_FORM = 10_000_000;
export const MOST_FORMS = 20;

export const idOfForm = (entryId: number, at: number) => entryId + at * NEXT_FORM;

/** The ids that the forms of an entry can have, by that of any of them. */
export const idsOfSameEntry = (id: number) =>
  Array.from({ length: MOST_FORMS }, (_, at) => idOfForm(id % NEXT_FORM, at));

/** In SQL, whether a row is the first of its entry. */
export const IS_FIRST_FORM = `id < ${NEXT_FORM}`;
