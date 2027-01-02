import { create } from "zustand";
import type { SearchResults, KanjiCharacter, NameEntry, CounterEntry } from "@/db/types";
import type { NameFilter } from "@/db/name-search";

export type SearchMode = "normal" | "kanji" | "radical" | "names" | "counter";

const EMPTY_RESULTS: SearchResults = { japanese: [], english: [] };

interface SearchState {
  query: string;
  results: SearchResults;
  isSearching: boolean;
  searchMode: SearchMode;
  kanjiResults: KanjiCharacter[];
  nameResults: NameEntry[];
  nameFilter: NameFilter;
  counterResults: CounterEntry[];
  selectedRadicals: string[];
  /** The kanji in the field whose page was opened, so that only typing opens one again. */
  openedKanji: string | null;
  setQuery: (query: string) => void;
  /** For a link, which is to words whatever was searched for last. */
  searchForWords: (query: string) => void;
  setResults: (results: SearchResults) => void;
  setIsSearching: (isSearching: boolean) => void;
  setSearchMode: (mode: SearchMode) => void;
  setKanjiResults: (results: KanjiCharacter[]) => void;
  setNameResults: (results: NameEntry[]) => void;
  setNameFilter: (filter: NameFilter) => void;
  setCounterResults: (results: CounterEntry[]) => void;
  toggleRadical: (radical: string) => void;
  setSelectedRadicals: (radicals: string[]) => void;
  setOpenedKanji: (literal: string) => void;
  clear: () => void;
}

export const useSearchStore = create<SearchState>((set, get) => ({
  query: "",
  results: EMPTY_RESULTS,
  isSearching: false,
  searchMode: "normal",
  kanjiResults: [],
  nameResults: [],
  nameFilter: "all" as NameFilter,
  counterResults: [],
  selectedRadicals: [],
  openedKanji: null,
  setQuery: (query) =>
    set((state) => (query === state.query ? state : { query, openedKanji: null })),
  searchForWords: (query) => {
    if (get().searchMode !== "normal") get().setSearchMode("normal");
    get().setQuery(query);
  },
  setResults: (results) => set({ results, isSearching: false }),
  setIsSearching: (isSearching) => set({ isSearching }),
  // What was typed is searched for again, which the page begins a moment later.
  setSearchMode: (searchMode) =>
    set(({ query }) => ({
      searchMode,
      results: EMPTY_RESULTS,
      isSearching: !!query.trim(),
      kanjiResults: [],
      nameResults: [],
      nameFilter: "all",
      counterResults: [],
      selectedRadicals: [],
      // A kanji that stands in the field is listed: its page opens as it is typed.
      openedKanji: query.trim(),
    })),
  setKanjiResults: (kanjiResults) => set({ kanjiResults, isSearching: false }),
  setNameResults: (nameResults) => set({ nameResults, isSearching: false }),
  // The names of one group never stand under the button of another.
  setNameFilter: (nameFilter) =>
    set((state) =>
      nameFilter === state.nameFilter
        ? state
        : { nameFilter, nameResults: [], isSearching: !!state.query.trim() },
    ),
  setCounterResults: (counterResults) => set({ counterResults, isSearching: false }),
  toggleRadical: (radical) =>
    set((state) => ({
      selectedRadicals: state.selectedRadicals.includes(radical)
        ? state.selectedRadicals.filter((r) => r !== radical)
        : [...state.selectedRadicals, radical],
    })),
  setSelectedRadicals: (selectedRadicals) => set({ selectedRadicals }),
  setOpenedKanji: (openedKanji) => set({ openedKanji }),
  clear: () =>
    set({
      query: "",
      results: EMPTY_RESULTS,
      isSearching: false,
      kanjiResults: [],
      nameResults: [],
      nameFilter: "all",
      counterResults: [],
      selectedRadicals: [],
      openedKanji: null,
    }),
}));
