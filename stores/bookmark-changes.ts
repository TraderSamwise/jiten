/** A word on its way into or out of a list: shown already, not yet written. */
export interface BookmarkChange {
  key: string;
  listId: string;
  added: boolean;
}

/** In the order they were asked for. */
export const changesUnderWay: BookmarkChange[] = [];

let changes = 0;

/** A list or what it holds has changed, so what was read before is out of date. */
export function noteListChange(): void {
  changes++;
}

/** Reads again if a change came between, and shows the result at once, before another can. */
export async function readBetweenChanges<T>(
  read: () => Promise<T>,
  show: (result: T) => void,
): Promise<void> {
  for (;;) {
    const before = changes;
    const result = await read();
    if (changes === before) return show(result);
  }
}
