import React, { useEffect, useState, useCallback, useReducer, useRef } from "react";
import {
  View,
  InteractionManager,
  ActivityIndicator,
  Dimensions,
  Modal,
  Platform,
  TextInput,
  ScrollView,
} from "react-native";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { useNavigation, useRouter, useFocusEffect } from "expo-router";
import { useTabRouter } from "@/lib/navigation";
import { measureInViewport } from "@/lib/viewport-position";
import { BOOKMARK_HIGHLIGHT_CLASS, BOOKMARK_HIGHLIGHT_STYLE } from "@/lib/bookmark-styles";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { DialogBackground, DialogTitle } from "@/components/ui/dialog";
import { withBuiltInLists } from "@/components/BuiltInLists";
import { LoadFailed } from "@/components/LoadFailed";
import { useRecount } from "@/hooks/useRecount";
import { useResultsAnnouncement } from "@/hooks/useResultsAnnouncement";
import { useSearchInAddress } from "@/hooks/useSearchInAddress";
import { useTextParams } from "@/hooks/useTextParams";
import { Badge } from "@/components/ui/badge";
import { PressableCard } from "@/components/ui/card";
import { SwipeableRow, type SwipeAction } from "@/components/SwipeableRow";
import { ListEntryCard } from "@/components/ListEntryCard";
import { FlashcardSettingsModal } from "@/components/FlashcardSettingsModal";
import { GamesModal } from "@/components/GamesModal";
import { SmartReviewModal } from "@/components/SmartReviewModal";
import { Trash2, EllipsisVertical, Check } from "@/lib/icons";
import { useUserDb } from "@/db/user-provider";
import { getUserDrizzle } from "@/db/drizzle";
import { describeLoadFailure } from "@/lib/describe-failure";
import { reasonOf } from "@/lib/reason-of";
import { useDatabase } from "@/db/provider";
import { useSmallDictionary } from "@/hooks/useSmallDictionary";
import { countMissing, getEntries, searchListEntries } from "@/db/search";
import { getKanjiBatchAsync } from "@/db/kanji-search";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useFeature } from "@/stores/flags";
import { useListsStore, readList, type ListScrollCache } from "@/stores/lists";
import {
  useListSortMode,
  isDictSort,
  SORT_ORDER,
  SORT_LABELS,
  KANJI_ONLY_MODES,
} from "@/stores/list-sort";
import { sortRowsByDictKey } from "@/lib/list-sort-keys";
import { ExportListModal } from "@/components/ExportListModal";
import { removeEntryFromList, removeKanjiFromList } from "@/lib/quick-bookmark";
import { countDueCards } from "@/db/missing-cards";
import { countSimpleCards } from "@/db/simple-queue";
import { countNewWordsToday } from "@/db/new-words";
import { countOf, describeCount } from "@/lib/describe-count";
import { readOrderProgress } from "@/lib/study-place";
import { JLPT_LIST_IDS } from "@/lib/seed-default-lists";
import { useSync } from "@/db/sync-provider";
import { useAtomValue } from "jotai";
import { dayResetHourAtom } from "@/stores/settings";
import { listItemKey } from "@/db/types";
import type { ListItem, KanjiCharacter, DictEntry } from "@/db/types";
import { schoolLabel } from "@/lib/kanji-labels";
import { useSidePadding } from "@/lib/use-container-width";

const PAGE_SIZE = 100;

type ListEntryRow = { entry_id: number; kanji_literal: string | null };

const countRows = (rows: ListEntryRow[]) => ({
  totalCount: rows.length,
  kanjiCount: rows.filter((r) => r.kanji_literal != null).length,
});

/** That a list has words of which its page shows nothing. Most come with the full dictionary. */
function MissingWords({ count }: { count: number }) {
  const small = useSmallDictionary();
  const [words, are] = [`${countOf(count, "word")} of this list`, count === 1 ? "is" : "are"];
  return (
    <View className="mt-2">
      <Text className="text-xs text-muted-foreground">
        {small
          ? `${words} ${are} not shown yet. ${small.text}`
          : `${words} ${are} not in the dictionary, and ${are} not shown.`}
      </Text>
      {small?.action && (
        <Pressable onPress={small.action.onPress} className="self-start py-1">
          <Text className="text-xs font-medium text-primary">{small.action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** Resolve a page of ListEntryRows into full ListItems */
async function resolvePageItems(dictDb: any, rows: ListEntryRow[]): Promise<ListItem[]> {
  const wordEntryIds: number[] = [];
  const kanjiLiterals: string[] = [];
  for (const r of rows) {
    if (r.kanji_literal != null) kanjiLiterals.push(r.kanji_literal);
    else wordEntryIds.push(r.entry_id);
  }

  const [wordEntries, kanjiEntries] = await Promise.all([
    wordEntryIds.length > 0 ? getEntries(dictDb, wordEntryIds) : Promise.resolve([]),
    kanjiLiterals.length > 0 ? getKanjiBatchAsync(dictDb, kanjiLiterals) : Promise.resolve([]),
  ]);

  const entryMap = new Map(wordEntries.map((e: DictEntry) => [e.id, e]));
  const kanjiMap = new Map(kanjiEntries.map((k: KanjiCharacter) => [k.literal, k]));

  const items: ListItem[] = [];
  for (const r of rows) {
    if (r.kanji_literal != null) {
      const k = kanjiMap.get(r.kanji_literal);
      if (k) items.push({ kind: "kanji", kanji: k });
    } else {
      const e = entryMap.get(r.entry_id);
      if (e) items.push({ kind: "entry", entry: e });
    }
  }
  return items;
}

function sameRows(a: ListEntryRow[], b: ListEntryRow[]): boolean {
  return (
    a.length === b.length &&
    a.every((r, i) => r.entry_id === b[i].entry_id && r.kanji_literal === b[i].kanji_literal)
  );
}

function ListDetailScreen() {
  const side = useSidePadding("list");
  const rowSide = useSidePadding("list", "px-4");
  const { id, q } = useTextParams<{ id: string; q?: string }>();
  const navigation = useNavigation();
  const router = useRouter();
  const tabRouter = useTabRouter();
  const userDb = useUserDb();
  const { dictDb, course } = useDatabase();
  const frames = course?.frames;
  // For the callbacks kept from an earlier render: the full dictionary replaces the small one.
  const dictDbRef = useRef(dictDb);
  dictDbRef.current = dictDb;
  const [items, setItems] = useState<ListItem[]>([]);
  const [counts, setCounts] = useState(() => countRows([]));
  const { totalCount, kanjiCount } = counts;
  /** Of how many words the page shows nothing, as the dictionary lacks them. */
  const [missingCount, setMissingCount] = useState(0);
  const allRowsRef = useRef<ListEntryRow[]>([]);
  const loadedCountRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [isMissing, setIsMissing] = useState(false);
  const [searchFailure, setSearchFailure] = useState<string | null>(null);
  const [moreFailure, setMoreFailure] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [settingsVisible, setSettingsVisible] = useState(false);
  const [exportModalVisible, setExportModalVisible] = useState(false);
  const [gamesModalVisible, setGamesModalVisible] = useState(false);
  const [smartReviewVisible, setSmartReviewVisible] = useState(false);
  const [menuVisible, setMenuVisible] = useState(false);
  const [menuPlace, setMenuPlace] = useState({ top: 0, right: 0 });
  const pageRef = useRef<View>(null);
  const afterMenu = useRef<(() => void) | null>(null);
  const [setupMode, setSetupMode] = useState(false);
  const [reviewCount, setReviewCount] = useState(0);
  const dayResetHour = useAtomValue(dayResetHourAtom);
  const recount = useRecount(dayResetHour);
  /** Of a list with a schedule: those the next session asks, and all there are. */
  const [newWords, setNewWords] = useState({ left: 0, unseen: 0 });
  const newCount = newWords.left;
  /** Of a list studied in order. Null until they are counted. */
  const [leftInOrder, setLeftInOrder] = useState<number | null>(null);
  const flashListRef = useRef<FlashListRef<ListItem>>(null);
  const [search, setSearch] = useState(q ?? "");
  useSearchInAddress(search, setSearch);
  const searchRef = useRef(search);
  searchRef.current = search;
  /** Bumped by whatever makes the results of a search under way outdated. */
  const searchGenRef = useRef(0);
  const [searchResults, setSearchResults] = useState<ListItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { lastSyncAt, markDirty } = useSync();
  const list = useListsStore((s) => s.lists.find((l) => l.id === id));
  /** Of the list itself, which only counts while the store does not have it. */
  const [listFailure, setListFailure] = useState<string | null>(null);
  const [wordsFailure, setWordsFailure] = useState<string | null>(null);
  const failure = wordsFailure ?? (list ? null : listFailure);
  const restoredOffsetRef = useRef<number | null>(null);
  const [chosenSort, setSortMode] = useListSortMode(id);
  const hasRtk = useFeature("rtk");
  // Kept for when the course is back.
  const sortMode = chosenSort === "heisig" && !hasRtk ? "list" : chosenSort;
  const hasKanji = kanjiCount > 0;
  const sortModes = SORT_ORDER.filter(
    (m) => (hasKanji || !KANJI_ONLY_MODES.includes(m)) && (hasRtk || m !== "heisig"),
  );
  // Mirror sortMode into a ref so a deferred/in-flight load reads the current
  // mode (jotai hydrates async), and a generation counter so only the latest
  // load commits — guards against the mount load clobbering a hydrated sort and
  // against rapid sort toggles racing.
  const sortModeRef = useRef(sortMode);
  sortModeRef.current = sortMode;
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const loadGenRef = useRef(0);
  /** Whether allRowsRef and items are of this list. */
  const isShownRef = useRef(false);
  /** What they were read from. */
  const shownFromRef = useRef<{ userDb: unknown; dictDb: unknown; id: unknown } | null>(null);

  // Load list from DB if not in store (e.g. direct navigation / refresh)

  useEffect(() => {
    if (!list && userDb && id) {
      loadListFromDb();
    }
  }, [list, userDb, id]);

  async function loadListFromDb() {
    if (!userDb || !id) return;
    try {
      const found = await readList(userDb, id);
      setIsMissing(!found);
      setListFailure(null);
      if (found) useListsStore.getState().addList(found);
    } catch (err) {
      setListFailure(describeFailure(err));
    }
  }

  function describeFailure(err: unknown) {
    const message = describeLoadFailure(err);
    if (message) console.error("[ListDetail] could not load the list", err);
    return message;
  }

  function retry() {
    setListFailure(null);
    setWordsFailure(null);
    if (!list) loadListFromDb();
    loadEntries();
  }

  function openMenu() {
    measureInViewport(pageRef.current, (x, y, width) => {
      setMenuPlace({ top: y + 4, right: Dimensions.get("window").width - x - width + 16 });
      setMenuVisible(true);
    });
  }

  /** What an entry does once the menu has gone: iOS opens no dialog while another one closes. */
  function leaveMenu(then: () => void) {
    setMenuVisible(false);
    // Android can, and never calls `onDismiss`.
    if (Platform.OS === "android") then();
    else afterMenu.current = then;
  }

  useEffect(() => {
    if (list) {
      navigation.setOptions({
        title: list.name,
        headerRight: () => (
          <Pressable
            onPress={openMenu}
            className="mr-2 p-2"
            accessibilityLabel="List menu"
            aria-expanded={menuVisible}
          >
            <EllipsisVertical size={20} className="text-foreground" />
          </Pressable>
        ),
      });
    }
  }, [list?.name, menuVisible]);

  // Initial load (with spinner)
  useEffect(() => {
    const from = shownFromRef.current;
    const isOfThisList = isShownRef.current && from?.userDb === userDb && from?.id === id;
    // The full dictionary in place of the small one: the rows stay, and are read from it below.
    if (isOfThisList) return;
    const task = InteractionManager.runAfterInteractions(() => {
      loadEntries();
    });
    return () => task.cancel();
  }, [userDb, dictDb, id]);

  // Reload when the sort changes (also fires once when the persisted sort
  // hydrates from storage after the initial "list"-order render).
  const sortInitRef = useRef(true);
  useEffect(() => {
    if (sortInitRef.current) {
      sortInitRef.current = false;
      return;
    }
    if (!userDb || !dictDb || !id) return;
    if (Platform.OS === "web") useListsStore.getState().clearScrollCache(id);
    flashListRef.current?.scrollToOffset({ offset: 0, animated: false });
    loadEntriesFresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortMode, sortMode === "heisig" && frames]);

  // Silent refresh after sync (no spinner — entries already visible)
  const prevSyncAt = useRef(lastSyncAt);
  useEffect(() => {
    if (prevSyncAt.current === lastSyncAt) return;
    prevSyncAt.current = lastSyncAt;
    if (lastSyncAt) loadEntriesFresh(true);
  }, [lastSyncAt]);

  // A word can be removed or added on the page it was opened from here, and cards studied.
  const [visits, noteVisit] = useReducer((n: number) => n + 1, 0);
  useFocusEffect(
    useCallback(() => {
      noteVisit();
      setStudyLoading(false);
      if (isShownRef.current) loadEntriesFresh(true);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [userDb, dictDb, id]),
  );

  /**
   * How many words are on their way out of the list. What goes through the whole list waits for the
   * last of them: of 6,000 words, each time takes long enough to hold up the next ones.
   */
  const removingRef = useRef(0);
  const [removals, noteRemoved] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!dictDb || totalCount === 0) return setMissingCount(0);
    if (removingRef.current > 0) return;
    let isCurrent = true;
    countMissing(dictDb, allRowsRef.current)
      .then((count) => isCurrent && setMissingCount(count))
      .catch((err) => {
        console.warn("[ListDetail] could not count the missing words:", err);
        // The number before this can be of other words.
        if (isCurrent) setMissingCount(0);
      });
    return () => {
      isCurrent = false;
    };
    // Of each new reading of the list, which can have other words and as many.
  }, [dictDb, counts, removals]);

  // Web only: restore scroll position from cache after hydration
  const hasItems = items.length > 0;
  useEffect(() => {
    if (Platform.OS !== "web" || !hasItems) return;
    const offset = restoredOffsetRef.current;
    if (offset == null || offset <= 0) return;
    restoredOffsetRef.current = null;
    requestAnimationFrame(() => {
      flashListRef.current?.scrollToOffset({ offset, animated: false });
    });
  }, [hasItems]);

  useEffect(() => {
    if (removingRef.current > 0) return;
    let isCurrent = true;
    if (totalCount > 0 && list) {
      updateStudyCount(() => isCurrent);
    } else {
      setReviewCount(0);
      setNewWords({ left: 0, unseen: 0 });
    }
    return () => {
      isCurrent = false;
    };
  }, [
    userDb,
    totalCount,
    list?.flashcardMode,
    list?.studyPosition,
    list?.newPerSession,
    dayResetHour,
    recount,
    visits,
    lastSyncAt,
    removals,
  ]);

  /** Shows what it finds only while `isCurrent`: a later count may be done sooner. */
  async function updateStudyCount(isCurrent: () => boolean) {
    if (!userDb || !list || !id) return;
    if (list.flashcardMode === "add_order") {
      const { left } = await readOrderProgress(getUserDrizzle(userDb), id);
      if (!isCurrent()) return;
      setLeftInOrder(left);
    } else if (list.flashcardMode === "simple_srs") {
      const { due, ...words } = await countSimpleCards(userDb, id, dayResetHour);
      if (!isCurrent()) return;
      setReviewCount(due);
      setNewWords(words);
    } else {
      const due = await countDueCards(userDb, id, dayResetHour);
      const words = await countNewWordsToday(userDb, id, dayResetHour);
      if (!isCurrent()) return;
      setReviewCount(due);
      setNewWords(words);
    }
  }

  async function loadEntries() {
    if (!userDb || !dictDb || !id) return;
    // Claim the latest generation so any in-flight loadEntriesFresh becomes stale
    // and can't clobber this load's committed state.
    ++loadGenRef.current;
    isShownRef.current = false;

    // Web only: try to restore from scroll cache (only if it was cached under the
    // current sort — otherwise fall through to a fresh sorted load).
    if (Platform.OS === "web") {
      const cached = useListsStore.getState().getScrollCache(id);
      if (
        cached &&
        cached.items.length > 0 &&
        cached.sortMode === sortModeRef.current &&
        cached.dictDb === dictDb
      ) {
        allRowsRef.current = cached.allRows;
        loadedCountRef.current = cached.loadedCount;
        isShownRef.current = true;
        shownFromRef.current = { userDb, dictDb, id };
        setCounts(countRows(cached.allRows));
        setItems(cached.items);
        restoredOffsetRef.current = cached.scrollOffset;
        setLoading(false);

        loadEntriesFresh(true);
        return;
      }
    }

    await loadEntriesFresh();
  }

  async function loadEntriesFresh(silent = false) {
    const reading = readEntries(silent);
    const gen = loadGenRef.current;
    try {
      await reading;
      if (gen !== loadGenRef.current) return;
      setWordsFailure(null);
    } catch (err) {
      // What is on the screen stays there if it could only not be refreshed.
      if (gen !== loadGenRef.current) return;
      const isOfDictionary = shownFromRef.current?.dictDb === dictDbRef.current;
      if (silent && isShownRef.current && isOfDictionary) return setLoading(false);
      const reason = describeFailure(err);
      if (!reason) return;
      setWordsFailure(reason);
      setLoading(false);
    }
  }

  /**
   * `silent` keeps the spinner away and as many rows on screen as there were. It
   * reads every row, as a sync can change one without giving it a newer date.
   */
  async function readEntries(silent: boolean) {
    const dictDb = dictDbRef.current;
    if (!userDb || !dictDb || !id) return;
    const gen = ++loadGenRef.current;
    const mode = sortModeRef.current;
    if (!silent) setLoading(true);

    // "added" sorts newest-first in SQL; every other mode starts from list order,
    // and dict-derived modes then re-sort in JS (dict data is a separate DB).
    const orderBy =
      mode === "added"
        ? "ORDER BY added_at DESC, id ASC"
        : "ORDER BY position ASC, added_at ASC, id ASC";
    let rows = await userDb.getAllAsync<ListEntryRow>(
      `SELECT entry_id, kanji_literal FROM list_entries WHERE list_id = ? AND deleted_at IS NULL ${orderBy}`,
      [id],
    );
    if (gen !== loadGenRef.current) return;
    if (isDictSort(mode)) {
      rows = await sortRowsByDictKey(dictDb, rows, mode, framesRef.current);
      if (gen !== loadGenRef.current) return;
    }

    const isSameDictionary = shownFromRef.current?.dictDb === dictDb;
    const isSame = isSameDictionary && sameRows(rows, allRowsRef.current);
    if (silent && isShownRef.current && isSame) {
      setLoading(false);
      return;
    }

    if (rows.length === 0) {
      setMoreFailure(null);
      allRowsRef.current = rows;
      setCounts(countRows(rows));
      isShownRef.current = true;
      shownFromRef.current = { userDb, dictDb, id };
      setItems([]);
      loadedCountRef.current = 0;
      setLoading(false);
      if (searchRef.current.trim()) runSearch(searchRef.current);
      if (Platform.OS === "web") {
        useListsStore.getState().clearScrollCache(id);
      }
      return;
    }

    // Step 2: Load only the first page of full entry details
    let firstPage: ListEntryRow[];
    let resolved: Awaited<ReturnType<typeof resolvePageItems>>;
    do {
      const count = silent ? Math.max(PAGE_SIZE, loadedCountRef.current) : PAGE_SIZE;
      firstPage = rows.slice(0, count);
      resolved = await resolvePageItems(dictDb, firstPage);
      if (gen !== loadGenRef.current) return;
      // More rows may have come onto the screen meanwhile.
    } while (silent && firstPage.length < Math.min(rows.length, loadedCountRef.current));
    setMoreFailure(null);
    allRowsRef.current = rows;
    setCounts(countRows(rows));
    isShownRef.current = true;
    shownFromRef.current = { userDb, dictDb, id };
    loadedCountRef.current = firstPage.length;
    setItems(resolved);
    setLoading(false);
    if (searchRef.current.trim()) runSearch(searchRef.current);

    if (Platform.OS === "web") {
      const { getScrollCache, setScrollCache } = useListsStore.getState();
      setScrollCache(id, {
        scrollOffset: silent ? (getScrollCache(id)?.scrollOffset ?? 0) : 0,
        items: resolved,
        allRows: rows,
        loadedCount: firstPage.length,
        sortMode: mode,
        dictDb,
      });
    }
  }

  const loadMore = useCallback(async () => {
    const dictDb = dictDbRef.current;
    if (!dictDb || loadingMoreRef.current) return;
    const rows = allRowsRef.current;
    const loaded = loadedCountRef.current;
    if (loaded >= rows.length) return;

    loadingMoreRef.current = true;
    setLoadingMore(true);
    setMoreFailure(null);
    const nextPage = rows.slice(loaded, loaded + PAGE_SIZE);
    const resolved = await resolvePageItems(dictDb, nextPage)
      .catch((err) => {
        console.error("[ListDetail] could not load more of the list", err);
        if (allRowsRef.current !== rows) return;
        setMoreFailure(`More of the list could not be loaded: ${reasonOf(err)}`);
      })
      .finally(() => {
        setLoadingMore(false);
        loadingMoreRef.current = false;
      });
    // The rows changed meanwhile, so the next page is another one.
    if (allRowsRef.current !== rows) return loadMore();
    if (!resolved) return;
    loadedCountRef.current += nextPage.length;
    setItems((prev) => [...prev, ...resolved]);
  }, []);

  // Search within list — debounced, queries dict DB then intersects with list entries
  const findInList = useCallback(
    async (query: string) => {
      const gen = ++searchGenRef.current;
      const dictDb = dictDbRef.current;
      if (!dictDb || !userDb || !id) return;
      const trimmed = query.trim();
      if (!trimmed) {
        setSearchResults(null);
        setSearching(false);
        return;
      }

      setSearching(true);
      setSearchFailure(null);

      // Build set of word entry IDs in this list
      const allRows = allRowsRef.current;
      const wordIds = new Set<number>();
      const kanjiLiterals: string[] = [];
      for (const r of allRows) {
        if (r.kanji_literal != null) kanjiLiterals.push(r.kanji_literal);
        else wordIds.add(r.entry_id);
      }

      // Search word entries via dict DB
      const matchedWordIds = await searchListEntries(dictDb, trimmed, wordIds);
      const wordItems =
        matchedWordIds.length > 0
          ? await resolvePageItems(
              dictDb,
              matchedWordIds.map((eid) => ({ entry_id: eid, kanji_literal: null })),
            )
          : [];

      // Search kanji entries by literal or meaning (simple client match — kanji lists are small)
      const lower = trimmed.toLowerCase();
      const matchedKanji = kanjiLiterals.filter((lit) => lit.includes(trimmed));
      // Also match by meaning if input is ascii
      let kanjiByMeaning: string[] = [];
      if (/^[a-zA-Z\s]+$/.test(trimmed) && kanjiLiterals.length > 0) {
        const allKanji = await getKanjiBatchAsync(dictDb, kanjiLiterals);
        kanjiByMeaning = allKanji
          .filter((k) => k.meanings.some((m) => m.toLowerCase().includes(lower)))
          .map((k) => k.literal);
      }
      const uniqueKanji = [...new Set([...matchedKanji, ...kanjiByMeaning])];
      const kanjiItems: ListItem[] =
        uniqueKanji.length > 0
          ? (await getKanjiBatchAsync(dictDb, uniqueKanji)).map((k) => ({
              kind: "kanji" as const,
              kanji: k,
            }))
          : [];

      if (gen !== searchGenRef.current) return;
      setSearchResults([...kanjiItems, ...wordItems]);
      setSearching(false);
    },
    [dictDb, userDb, id],
  );

  const runSearch = useCallback(
    async (query: string) => {
      const finding = findInList(query);
      const gen = searchGenRef.current;
      try {
        await finding;
      } catch (err) {
        if (gen !== searchGenRef.current) return;
        console.error("[ListDetail] could not search the list", err);
        setSearchFailure(`The search failed: ${reasonOf(err)}`);
        setSearchResults([]);
        setSearching(false);
      }
    },
    [findInList],
  );

  // Trigger search on query change
  useEffect(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    ++searchGenRef.current;
    setSearchFailure(null);
    const trimmed = search.trim();
    if (!trimmed) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    setSearchResults([]);
    searchDebounceRef.current = setTimeout(() => runSearch(trimmed), 250);
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [search, runSearch]);

  useResultsAnnouncement(
    search,
    searching || searchFailure ? null : (searchResults?.length ?? null),
  );

  // Web only: onScroll handler for caching scroll position + manual pagination.
  // We handle pagination here instead of onEndReached on web to avoid
  // FlashList's internal layout effects creating a feedback loop with setState.
  const handleScroll = useCallback(
    (e: {
      nativeEvent: {
        contentOffset: { y: number };
        contentSize: { height: number };
        layoutMeasurement: { height: number };
      };
    }) => {
      if (Platform.OS !== "web" || !id) return;
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      // Cache scroll position (direct mutation, no Zustand re-render)
      const cached = useListsStore.getState().scrollCache[id];
      if (cached) {
        cached.scrollOffset = contentOffset.y;
      }
      // Manual pagination: trigger loadMore when near the end
      const distanceFromEnd = contentSize.height - layoutMeasurement.height - contentOffset.y;
      if (distanceFromEnd < layoutMeasurement.height * 0.5 && distanceFromEnd >= 0) {
        loadMore();
      }
    },
    [id, loadMore],
  );

  // Web only: keep scroll cache items in sync after each render (outside layout phase)
  useEffect(() => {
    if (Platform.OS !== "web" || !id || items.length === 0) return;
    const cached = useListsStore.getState().scrollCache[id];
    if (cached) {
      cached.items = items;
      cached.loadedCount = loadedCountRef.current;
    }
  }, [items, id]);

  async function handleRemoveItem(item: ListItem) {
    if (!userDb) return;
    const isItem = (r: ListEntryRow) =>
      item.kind === "kanji"
        ? r.kanji_literal === item.kanji.literal
        : r.entry_id === item.entry.id && r.kanji_literal == null;
    if (!allRowsRef.current.some(isItem)) return;

    const db = getUserDrizzle(userDb);
    removingRef.current++;
    try {
      if (item.kind === "kanji") await removeKanjiFromList(db, item.kanji.literal, id);
      else await removeEntryFromList(db, item.entry.id, id);
      // A load already under way may have read the word.
      ++loadGenRef.current;
      takeOut(item, isItem);
    } finally {
      removingRef.current--;
      markDirty();
      // Also if this one was refused, or had gone by another tap: the ones before left it to this.
      if (removingRef.current === 0) {
        noteRemoved();
        loadEntriesFresh(true);
        if (searchRef.current.trim()) runSearch(searchRef.current);
      }
    }
  }

  function takeOut(item: ListItem, isItem: (row: ListEntryRow) => boolean) {
    // A second tap may have got here first.
    const rows = allRowsRef.current;
    const rest = rows.filter((r) => !isItem(r));
    if (rest.length === rows.length) return;
    // The next page starts where the rows on screen end, now one earlier.
    loadedCountRef.current -= rows.slice(0, loadedCountRef.current).filter(isItem).length;
    allRowsRef.current = rest;
    setCounts(countRows(rest));
    const others = (i: ListItem) => listItemKey(i) !== listItemKey(item);
    setItems((prev) => prev.filter(others));
    setSearchResults((prev) => prev && prev.filter(others));
  }

  const renderItem = useCallback(
    ({ item }: { item: ListItem }) => {
      const actions: SwipeAction[] = list?.isDefault
        ? []
        : [
            {
              label: "Remove",
              icon: Trash2,
              color: "#dc2626",
              onPress: () => handleRemoveItem(item),
            },
          ];

      if (item.kind === "kanji") {
        const isBookmarked = useBookmarkStore
          .getState()
          .bookmarkedIds.has(`k:${item.kanji.literal}`);
        return (
          <SwipeableRow actions={actions}>
            <PressableCard
              className="mb-1 p-3"
              onPress={() => tabRouter.pushKanji(item.kanji.literal)}
            >
              <View
                className={isBookmarked ? BOOKMARK_HIGHLIGHT_CLASS : undefined}
                style={isBookmarked ? BOOKMARK_HIGHLIGHT_STYLE : undefined}
              >
                <View className="flex-row items-baseline gap-2">
                  <Text className="text-lg font-bold text-foreground">{item.kanji.literal}</Text>
                  <Text className="text-sm text-muted-foreground" numberOfLines={1}>
                    {[...item.kanji.readingsOn, ...item.kanji.readingsKun].join("、")}
                  </Text>
                  <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
                    {item.kanji.meanings.join(", ")}
                  </Text>
                </View>
                {(item.kanji.jlptLevel != null || item.kanji.grade != null) && (
                  <View className="flex-row gap-1 mt-1">
                    {item.kanji.jlptLevel != null && (
                      <Badge variant="secondary" label={`N${item.kanji.jlptLevel}`} />
                    )}
                    {item.kanji.grade != null && (
                      <Badge variant="secondary" label={schoolLabel(item.kanji.grade)} />
                    )}
                  </View>
                )}
              </View>
            </PressableCard>
          </SwipeableRow>
        );
      }

      return (
        <SwipeableRow actions={actions}>
          <ListEntryCard entry={item.entry} />
        </SwipeableRow>
      );
    },
    [userDb, id, list?.isDefault],
  );

  const [studyLoading, setStudyLoading] = useState(false);
  const [footerHeight, setFooterHeight] = useState(0);
  function handleStudy() {
    if (!list?.configured) {
      setSetupMode(true);
      setSettingsVisible(true);
    } else {
      setStudyLoading(true);
      setTimeout(() => router.push(`/lists/study?listId=${id}`), 100);
    }
  }

  if (failure || (isMissing && !list)) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        {failure ? (
          <LoadFailed message={failure} onRetry={retry} />
        ) : (
          <Text className="px-8 text-center text-muted-foreground">
            This list does not exist. It may have been deleted.
          </Text>
        )}
      </View>
    );
  }

  if (loading) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator size="large" />
        <Text className="mt-4 text-muted-foreground">Loading list...</Text>
      </View>
    );
  }

  const isScheduled = list?.flashcardMode === "srs" || list?.flashcardMode === "simple_srs";
  const studyLabel = isScheduled
    ? reviewCount > 0 && newCount > 0
      ? `Study (${reviewCount} due, ${newCount} new)`
      : reviewCount > 0
        ? `Study (${reviewCount} due)`
        : newCount > 0
          ? `Study (${newCount} new)`
          : "Study"
    : !list?.configured || totalCount === 0 // not set up yet: nobody has chosen this order
      ? `Study (${countOf(totalCount, "card")})`
      : leftInOrder === null
        ? "Study"
        : leftInOrder > 0
          ? `Study (${leftInOrder} left)`
          : "Study (finished)";

  return (
    <View ref={pageRef} className="flex-1 bg-background">
      {searching && (
        <View className="absolute inset-0 z-10 items-center justify-center" pointerEvents="none">
          <ActivityIndicator size="large" />
        </View>
      )}
      <FlashList
        ref={flashListRef}
        data={searchResults ?? items}
        renderItem={renderItem}
        keyExtractor={(item) => listItemKey(item)}
        onEndReached={searchResults ? undefined : Platform.OS === "web" ? undefined : loadMore}
        onEndReachedThreshold={0.5}
        onScroll={searchResults ? undefined : Platform.OS === "web" ? handleScroll : undefined}
        scrollEventThrottle={Platform.OS === "web" ? 200 : undefined}
        contentContainerStyle={{
          paddingHorizontal: side,
          paddingTop: 8,
          paddingBottom: Math.max(80, footerHeight + 10),
        }}
        ListHeaderComponent={
          totalCount > 0 ? (
            <View className="mb-2">
              <TextInput
                className="min-h-10 rounded-lg border border-border bg-background px-3 py-0 text-foreground placeholder:text-muted-foreground"
                placeholder={`Search ${describeCount(totalCount, kanjiCount)}...`}
                accessibilityLabel="Search this list"
                value={search}
                onChangeText={setSearch}
                clearButtonMode="while-editing"
                autoCorrect={false}
                autoCapitalize="none"
              />
              {missingCount > 0 && <MissingWords count={missingCount} />}
              {JLPT_LIST_IDS.includes(id) && (
                <Text className="mt-2 text-xs text-muted-foreground">
                  Levels are a guide and can change with the dictionary. Your list keeps its words.
                </Text>
              )}
            </View>
          ) : null
        }
        ListEmptyComponent={
          searchFailure ? (
            <LoadFailed message={searchFailure} onRetry={() => runSearch(search)} />
          ) : !searching ? (
            <View className="items-center pt-10">
              <Text className="text-muted-foreground text-center">
                {search.trim()
                  ? "No matching entries."
                  : totalCount > 0
                    ? ""
                    : "This list is empty.\nSearch for words and add them here."}
              </Text>
            </View>
          ) : null
        }
        ListFooterComponent={
          loadingMore ? (
            <View className="py-4 items-center">
              <ActivityIndicator size="small" />
            </View>
          ) : moreFailure &&
            !searchResults &&
            loadedCountRef.current < allRowsRef.current.length ? (
            <LoadFailed message={moreFailure} onRetry={loadMore} />
          ) : null
        }
      />

      {/* Sticky study footer */}
      <View
        className="absolute bottom-0 left-0 right-0 border-t border-border bg-background py-3"
        style={{ paddingHorizontal: rowSide }}
        onLayout={(e) => setFooterHeight(Math.ceil(e.nativeEvent.layout.height))}
      >
        <View className="flex-row gap-2">
          <Button
            className="flex-1"
            onPress={handleStudy}
            disabled={
              studyLoading ||
              (isScheduled
                ? reviewCount === 0 && newWords.unseen === 0 // a session can add more for today
                : totalCount === 0)
            }
            style={studyLoading ? { opacity: 1 } : undefined}
            aria-busy={studyLoading}
            label={studyLabel}
          >
            {studyLoading && <ActivityIndicator size="small" className="text-primary-foreground" />}
          </Button>
          {/* They are all played with words. */}
          {totalCount > kanjiCount && (
            <Button
              className="flex-1"
              variant="outline"
              label="Games"
              onPress={() => setGamesModalVisible(true)}
            />
          )}
        </View>
      </View>

      {/* Dropdown menu */}
      <Modal
        visible={menuVisible}
        transparent
        animationType="none"
        onRequestClose={() => setMenuVisible(false)}
        onDismiss={() => {
          afterMenu.current?.();
          afterMenu.current = null;
        }}
        aria-label="List menu"
      >
        <View className="flex-1">
          <View
            className="absolute z-10 rounded-lg border border-border bg-background shadow-lg min-w-[200px]"
            style={menuPlace}
          >
            <DialogTitle className="sr-only">List menu</DialogTitle>
            <ScrollView
              style={{
                maxHeight: Math.min(460, Dimensions.get("window").height - menuPlace.top - 8),
              }}
              showsVerticalScrollIndicator={false}
            >
              <View className="px-4 py-2 border-b border-border">
                <Text className="text-xs font-semibold uppercase text-muted-foreground">
                  Sort by
                </Text>
              </View>
              {sortModes.map((m) => (
                <Pressable
                  key={m}
                  className="flex-row items-center justify-between px-4 py-3 border-b border-border"
                  onPress={() => leaveMenu(() => setSortMode(m))}
                  selected={sortMode === m}
                >
                  <Text className="text-sm text-foreground">{SORT_LABELS[m]}</Text>
                  {sortMode === m && <Check size={16} className="text-primary" />}
                </Pressable>
              ))}
              <Pressable
                className="px-4 py-3 border-b border-border"
                onPress={() => leaveMenu(() => setSettingsVisible(true))}
              >
                <Text className="text-sm text-foreground">Flashcard Settings</Text>
              </Pressable>
              <Pressable
                className="px-4 py-3 border-b border-border"
                onPress={() => leaveMenu(() => router.push(`/lists/stats?listId=${id}`))}
              >
                <Text className="text-sm text-foreground">Review Statistics</Text>
              </Pressable>
              <Pressable
                className="px-4 py-3 border-b border-border"
                onPress={() =>
                  leaveMenu(() => router.push(`/lists/marked-for-review?listId=${id}`))
                }
              >
                <Text className="text-sm text-foreground">Marked for Review</Text>
              </Pressable>
              {!list?.isDefault && (
                <Pressable
                  className="px-4 py-3 border-b border-border"
                  onPress={() => leaveMenu(() => setSmartReviewVisible(true))}
                >
                  <Text className="text-sm text-foreground">Smart Review</Text>
                </Pressable>
              )}
              <Pressable
                className="px-4 py-3"
                onPress={() => leaveMenu(() => setExportModalVisible(true))}
              >
                <Text className="text-sm text-foreground">Export List</Text>
              </Pressable>
            </ScrollView>
          </View>
          <DialogBackground onPress={() => setMenuVisible(false)} isOnlyWayOut />
        </View>
      </Modal>

      <FlashcardSettingsModal
        visible={settingsVisible}
        onClose={() => {
          setSettingsVisible(false);
          setSetupMode(false);
        }}
        listId={id!}
        onStartStudy={
          setupMode
            ? () => {
                setSettingsVisible(false);
                setSetupMode(false);
                router.push(`/lists/study?listId=${id}`);
              }
            : undefined
        }
      />

      <ExportListModal
        visible={exportModalVisible}
        onClose={() => setExportModalVisible(false)}
        listId={id!}
        listName={list?.name ?? ""}
      />

      <GamesModal
        visible={gamesModalVisible}
        onClose={() => setGamesModalVisible(false)}
        listId={id!}
      />

      <SmartReviewModal
        visible={smartReviewVisible}
        onClose={() => setSmartReviewVisible(false)}
        sourceList={list}
      />
    </View>
  );
}

export default withBuiltInLists(ListDetailScreen, { param: "id", hasHeader: true });
