import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAtom } from "jotai";
import { atomWithStorage, createJSONStorage } from "jotai/utils";

export type SortMode = "list" | "added" | "freq" | "heisig" | "strokes";

export const SORT_LABELS: Record<SortMode, string> = {
  list: "List order",
  added: "Date added",
  freq: "Frequency",
  heisig: "Heisig (RTK)",
  strokes: "Stroke count",
};

/** Order the menu presents; kanji-only modes are filtered out for word lists. */
export const SORT_ORDER: SortMode[] = ["list", "added", "freq", "heisig", "strokes"];
export const KANJI_ONLY_MODES: readonly SortMode[] = ["heisig", "strokes"];

/** Dict-derived modes need a bulk key fetch + JS re-sort; the rest are plain SQL ORDER BY. */
export function isDictSort(mode: SortMode): boolean {
  return mode === "freq" || mode === "heisig" || mode === "strokes";
}

type SortModes = Record<string, SortMode>;

const KEY = "listSortModes";
const storage = createJSONStorage<SortModes>(() => AsyncStorage);
const listSortModesAtom = atomWithStorage<SortModes>(
  KEY,
  {},
  {
    ...storage,
    // A list opens all the same if this fails, in its own order until the next time.
    getItem: async (key, none) => {
      try {
        return await storage.getItem(key, none);
      } catch (err) {
        console.warn("[list-sort] could not read the orders", err);
        return none;
      }
    },
  },
);

/** Per-list sort preference, persisted locally (view-only; does not affect study order). */
export function useListSortMode(listId: string | undefined): [SortMode, (mode: SortMode) => void] {
  const [modes, setModes] = useAtom(listSortModesAtom);
  const mode = (listId ? modes[listId] : undefined) ?? "list";
  const setMode = (next: SortMode) => {
    if (!listId) return;
    // Added to what is stored, as what is shown lacks the others if it could not be read.
    setModes(async () => ({ ...(await storage.getItem(KEY, {})), [listId]: next }));
  };
  return [mode, setMode];
}
