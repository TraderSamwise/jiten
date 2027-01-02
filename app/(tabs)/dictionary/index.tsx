import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, SectionList, ActivityIndicator, ScrollView } from "react-native";
import { useRouter } from "expo-router";
import { isKanji } from "@tradersamwise/jiten-reader-core";
import { Button } from "@/components/ui/button";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { useResultsAnnouncement, type Told } from "@/hooks/useResultsAnnouncement";
import { useSmallDictionary } from "@/hooks/useSmallDictionary";
import { useStartAtTop } from "@/hooks/useStartAtTop";
import { DictUpdateOffer } from "@/components/DictUpdateOffer";
import { EntryCard } from "@/components/EntryCard";
import { GlossGroupCard } from "@/components/GlossGroupCard";
import { KanjiCard } from "@/components/KanjiCard";
import { NameCard } from "@/components/NameCard";
import { ResultList } from "@/components/ResultList";
import { CounterCard } from "@/components/CounterCard";
import { DataNotReady } from "@/components/DataNotReady";
import { SmallDictionaryNote } from "@/components/SmallDictionaryNote";
import { LoadFailed } from "@/components/LoadFailed";
import { useSearchInAddress } from "@/hooks/useSearchInAddress";
import { useTextParams } from "@/hooks/useTextParams";
import { reasonOf } from "@/lib/reason-of";
import { useSearchStore } from "@/stores/search";
import { useDatabase } from "@/db/provider";
import { searchDictionary } from "@/db/search";
import { searchNames, type NameFilter } from "@/db/name-search";
import { searchCounters } from "@/db/counter-search";
import {
  searchKanjiAsync,
  searchByRadicalsAsync,
  getAllRadicalsAsync,
  getKanjiAsync,
} from "@/db/kanji-search";
import { groupByGloss } from "@/lib/gloss-groups";
import type { DictEntry, GlossGroup, KanjiCharacter, NameEntry, CounterEntry } from "@/db/types";
import { useSidePadding } from "@/lib/use-container-width";

interface Section {
  title: string;
  type: "words" | "definitions" | "names";
  data: (DictEntry | GlossGroup | NameEntry)[];
}

const isSingleKanji = (input: string) => [...input].length === 1 && isKanji(input);

/** Several of these pages can lie open, one over the other, and all show the search of the store. */
const TOLD: Told = { result: null };

/** Why something could not be read, in its place, until it is read again: `begin()`. */
function useFailure(what: string, onRetry?: () => void) {
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const begin = useCallback(() => setFailure(null), []);
  const fail = useCallback(
    (err: unknown) => {
      console.error(`${what}:`, err);
      setFailure(`${what}: ${reasonOf(err)}`);
    },
    [what],
  );
  const retry = () => {
    onRetry?.();
    setAttempt((count) => count + 1);
  };
  return {
    attempt,
    begin,
    fail,
    failed: failure && <LoadFailed message={failure} onRetry={retry} />,
  };
}

/** A search tried again begins a moment later, and nothing was found only once it has ended. */
const useSearchFailure = () =>
  useFailure("The search failed", () => useSearchStore.getState().setIsSearching(true));

/** One of each kind that the field takes. */
const EXAMPLES = ["water", "食べる", "arigatou"];

function Examples() {
  const setQuery = useSearchStore((s) => s.setQuery);
  return (
    <View className="mt-4 flex-row flex-wrap items-center justify-center gap-2">
      <Text className="text-sm text-muted-foreground">Try</Text>
      {EXAMPLES.map((example) => (
        <Pressable
          key={example}
          onPress={() => setQuery(example)}
          hitSlop={6}
          className="rounded-full bg-secondary px-3 py-1 active:opacity-70"
        >
          <Text className="text-sm text-secondary-foreground">{example}</Text>
        </Pressable>
      ))}
    </View>
  );
}

// ─── Radical Mode View ───

function RadicalSearchView() {
  const side = useSidePadding("list");
  const gridSide = useSidePadding("list", 12);
  const { dictDb, isReady } = useDatabase();
  const selectedRadicals = useSearchStore((s) => s.selectedRadicals);
  const toggleRadical = useSearchStore((s) => s.toggleRadical);
  const setSelectedRadicals = useSearchStore((s) => s.setSelectedRadicals);
  const kanjiResults = useSearchStore((s) => s.kanjiResults);
  const setKanjiResults = useSearchStore((s) => s.setKanjiResults);
  const isSearching = useSearchStore((s) => s.isSearching);
  const setIsSearching = useSearchStore((s) => s.setIsSearching);
  const [allRadicals, setAllRadicals] = useState<string[]>([]);
  const grid = useFailure("The components could not be loaded");
  const { attempt, begin, fail, failed } = useSearchFailure();

  useEffect(() => {
    if (!dictDb || !isReady) return;
    let dropped = false;
    grid.begin();
    getAllRadicalsAsync(dictDb)
      .then((radicals) => !dropped && setAllRadicals(radicals))
      .catch((err) => !dropped && grid.fail(err));
    return () => {
      dropped = true;
    };
  }, [dictDb, isReady, grid.attempt, grid.begin, grid.fail]);

  useEffect(() => {
    begin();
    if (!dictDb || !isReady) return;

    if (selectedRadicals.length === 0) {
      setKanjiResults([]);
      return;
    }

    let dropped = false;
    const show = (found: KanjiCharacter[]) => {
      if (!dropped) setKanjiResults(found);
    };
    setIsSearching(true);
    searchByRadicalsAsync(dictDb, selectedRadicals)
      .then(show)
      .catch((err) => {
        show([]);
        if (!dropped) fail(err);
      });
    return () => {
      dropped = true;
    };
  }, [dictDb, isReady, selectedRadicals, attempt, begin, fail]);
  useResultsAnnouncement(
    selectedRadicals.join(""),
    !isReady || !dictDb || isSearching || failed ? null : kanjiResults.length,
    TOLD,
  );

  return (
    <View className="flex-1">
      {grid.failed}
      {/* Radical grid */}
      <ScrollView
        className="max-h-48 border-b border-border"
        contentContainerStyle={{
          paddingVertical: 12,
          paddingHorizontal: gridSide,
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        {allRadicals.map((r) => {
          const selected = selectedRadicals.includes(r);
          return (
            <Pressable
              key={r}
              onPress={() => toggleRadical(r)}
              selected={selected}
              className={`h-9 w-9 items-center justify-center rounded-lg active:opacity-70 ${
                selected ? "bg-primary" : "bg-secondary"
              }`}
            >
              <Text
                className={`text-lg ${selected ? "text-primary-foreground font-bold" : "text-foreground"}`}
              >
                {r}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {selectedRadicals.length > 0 && (
        <View
          className="flex-row items-center justify-between gap-3 border-b border-border py-1"
          style={{ paddingHorizontal: gridSide }}
        >
          <Text className="flex-1 text-base text-foreground" numberOfLines={1}>
            {selectedRadicals.join(" ")}
          </Text>
          <Button
            variant="ghost"
            size="sm"
            label="Clear"
            accessibilityLabel="Clear the radicals"
            onPress={() => setSelectedRadicals([])}
          />
        </View>
      )}

      {/* Results */}
      {isSearching && (
        <View className="absolute inset-0 z-10 items-center justify-center" pointerEvents="none">
          <ActivityIndicator size="large" />
        </View>
      )}

      <ResultList
        search={selectedRadicals.join("")}
        data={kanjiResults}
        keyExtractor={(item) => item.literal}
        renderItem={({ item }) => <KanjiCard kanji={item} />}
        keyboardShouldPersistTaps="always"
        contentContainerStyle={{ paddingHorizontal: side, paddingBottom: 20, paddingTop: 8 }}
        ListEmptyComponent={
          failed ? (
            failed
          ) : selectedRadicals.length > 0 && !isSearching ? (
            <View className="items-center pt-10">
              <Text className="text-muted-foreground">No kanji found</Text>
            </View>
          ) : selectedRadicals.length === 0 ? (
            <View className="items-center pt-10">
              <Text className="text-muted-foreground">Select radicals above to search</Text>
            </View>
          ) : null
        }
      />
    </View>
  );
}

// ─── Main Screen ───

export default function SearchScreen() {
  const side = useSidePadding("list");
  const rowSide = useSidePadding("list", "px-4");
  const { dictDb, extendedDb, isReady } = useDatabase();
  const query = useSearchStore((s) => s.query);
  const results = useSearchStore((s) => s.results);
  const isSearching = useSearchStore((s) => s.isSearching);
  const setResults = useSearchStore((s) => s.setResults);
  const setIsSearching = useSearchStore((s) => s.setIsSearching);
  const setQuery = useSearchStore((s) => s.setQuery);
  const searchMode = useSearchStore((s) => s.searchMode);
  const kanjiResults = useSearchStore((s) => s.kanjiResults);
  const setKanjiResults = useSearchStore((s) => s.setKanjiResults);
  const nameResults = useSearchStore((s) => s.nameResults);
  const setNameResults = useSearchStore((s) => s.setNameResults);
  const nameFilter = useSearchStore((s) => s.nameFilter);
  const setNameFilter = useSearchStore((s) => s.setNameFilter);
  const counterResults = useSearchStore((s) => s.counterResults);
  const setCounterResults = useSearchStore((s) => s.setCounterResults);
  const setOpenedKanji = useSearchStore((s) => s.setOpenedKanji);
  const { attempt, begin, fail, failed } = useSearchFailure();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchGenRef = useRef(0);
  const lastNameQuery = useRef("");
  const wordList = useRef<SectionList<Section["data"][number], Section>>(null);
  useStartAtTop(query.trim(), results, () =>
    wordList.current?.getScrollResponder()?.scrollTo({ y: 0, animated: false }),
  );
  /** For a search that the field, the mode or the dictionary has moved on from. */
  const dropSearch = useCallback(() => {
    searchGenRef.current++;
    if (debounceRef.current) clearTimeout(debounceRef.current);
  }, []);
  // The flag is shared with a dictionary screen below this one, whose search has ended.
  useEffect(() => () => setIsSearching(false), [setIsSearching]);
  const router = useRouter();
  const params = useTextParams<{ q?: string }>();
  const initializedRef = useRef(false);

  // Seed store from URL query param on mount (for deep links)
  useEffect(() => {
    if (!initializedRef.current && params.q && !query) {
      setQuery(params.q);
    }
    initializedRef.current = true;
  }, []);

  // The other modes leave the address of the last search as it is.
  useSearchInAddress(searchMode === "normal" ? query : (params.q ?? ""));

  // Normal mode search
  useEffect(() => {
    if (searchMode !== "normal") return;
    begin();
    if (!dictDb || !isReady) return;

    if (!query.trim()) {
      setResults({ japanese: [], english: [] });
      setIsSearching(false);
      return;
    }

    const gen = searchGenRef.current;
    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const isWanted = () => gen === searchGenRef.current;
        const searchResults = await searchDictionary(dictDb, query, 50, extendedDb, isWanted);
        if (gen !== searchGenRef.current) return;
        setResults(searchResults);
      } catch (err) {
        if (gen !== searchGenRef.current) return;
        fail(err);
        setResults({ japanese: [], english: [] });
      }
      setIsSearching(false);
    }, 200);

    return dropSearch;
  }, [dictDb, extendedDb, isReady, query, searchMode, attempt, begin, fail]);

  // Kanji mode search
  useEffect(() => {
    if (searchMode !== "kanji") return;
    begin();
    if (!dictDb || !isReady) return;

    const trimmed = query.trim();
    if (!trimmed) {
      setKanjiResults([]);
      return;
    }

    // Single kanji → navigate to detail, and list it for when the user comes back
    if (isSingleKanji(trimmed)) {
      const gen = searchGenRef.current;
      setIsSearching(true);
      getKanjiAsync(dictDb, trimmed)
        .then((k) => {
          if (gen !== searchGenRef.current) return;
          setKanjiResults(k ? [k] : []);
          if (!k || useSearchStore.getState().openedKanji === trimmed) return;
          setOpenedKanji(trimmed);
          router.push(`/dictionary/kanji/${encodeURIComponent(trimmed)}`);
        })
        .catch((err) => {
          if (gen !== searchGenRef.current) return;
          fail(err);
          setKanjiResults([]);
        });
      return dropSearch;
    }

    const gen = searchGenRef.current;
    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const results = await searchKanjiAsync(dictDb, trimmed);
        if (gen !== searchGenRef.current) return;
        setKanjiResults(results);
      } catch (err) {
        if (gen !== searchGenRef.current) return;
        fail(err);
        setKanjiResults([]);
      }
    }, 200);

    return dropSearch;
  }, [dictDb, isReady, query, searchMode, attempt, begin, fail]);

  // Names mode search
  useEffect(() => {
    if (searchMode !== "names") return;
    begin();
    if (!extendedDb || !isReady) return;

    const trimmed = query.trim();
    if (!trimmed) {
      setNameResults([]);
      return;
    }

    // A tap on another group is not followed by more letters.
    const delay = query === lastNameQuery.current ? 0 : 200;
    lastNameQuery.current = query;
    const gen = searchGenRef.current;
    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const isWanted = () => gen === searchGenRef.current;
        const results = await searchNames(extendedDb, trimmed, 30, nameFilter, isWanted);
        if (gen !== searchGenRef.current) return;
        setNameResults(results);
      } catch (err) {
        if (gen !== searchGenRef.current) return;
        fail(err);
        setNameResults([]);
      }
    }, delay);

    return dropSearch;
  }, [extendedDb, isReady, query, searchMode, nameFilter, attempt, begin, fail]);

  // Counter mode search
  useEffect(() => {
    if (searchMode !== "counter") return;
    begin();
    if (!extendedDb || !isReady) return;

    const trimmed = query.trim();
    if (!trimmed) {
      setCounterResults([]);
      return;
    }

    const gen = searchGenRef.current;
    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const results = await searchCounters(extendedDb, dictDb, trimmed);
        if (gen !== searchGenRef.current) return;
        setCounterResults(results);
      } catch (err) {
        if (gen !== searchGenRef.current) return;
        fail(err);
        setCounterResults([]);
      }
    }, 200);

    return dropSearch;
  }, [extendedDb, dictDb, isReady, query, searchMode, attempt, begin, fail]);

  const sections = useMemo<Section[]>(() => {
    if (searchMode !== "normal") return [];
    const s: Section[] = [];
    if (results.englishMatches && results.englishMatches.length > 0) {
      const groups = groupByGloss(results.englishMatches);
      s.push({ title: "Definitions", type: "definitions", data: groups });
    } else if (results.japanese.length > 0) {
      s.push({ title: "Words", type: "words", data: results.japanese });
    } else if (results.firstName) {
      s.push({ title: "Names", type: "names", data: [results.firstName] });
    }
    return s;
  }, [results, searchMode]);

  const hasBothSections = sections.length > 1;

  const shownCount = {
    normal: sections.reduce((sum, section) => sum + section.data.length, 0),
    kanji: kanjiResults.length,
    // Tells of its own results.
    radical: null,
    names: nameResults.length,
    counter: counterResults.length,
  }[searchMode];
  const isSearchable =
    isReady && (searchMode === "names" || searchMode === "counter" ? extendedDb : dictDb);
  const small = useSmallDictionary();
  const firstWord = searchMode === "normal" ? results.firstWord : undefined;
  const noEntry = "No entry for the whole text.";
  const resultsFor = `Results for ${firstWord}:`;
  useResultsAnnouncement(
    query,
    !isSearchable || isSearching || failed ? null : shownCount,
    TOLD,
    // The small dictionary lacks no kanji.
    searchMode === "normal" ? small?.text : undefined,
    firstWord && [noEntry, small?.text, resultsFor].filter(Boolean).join(" "),
  );

  const renderItem = useCallback(
    ({ item, section }: { item: Section["data"][number]; section: Section }) => {
      if (section.type === "definitions") {
        return <GlossGroupCard group={item as GlossGroup} />;
      }
      if (section.type === "names") return <NameCard name={item as NameEntry} />;
      return <EntryCard entry={item as DictEntry} showsMarks />;
    },
    [],
  );

  const renderSectionHeader = useCallback(
    ({ section }: { section: Section }) => {
      if (!hasBothSections) return null;
      return (
        <View className="pb-1 pt-3 px-1 bg-background">
          <Text className="text-sm font-medium text-muted-foreground">{section.title}</Text>
        </View>
      );
    },
    [hasBothSections],
  );

  if (!isReady) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator size="large" />
        <Text className="mt-4 text-muted-foreground">Loading dictionary...</Text>
      </View>
    );
  }

  // Radical mode
  if (searchMode === "radical") {
    return (
      <View className="flex-1 bg-background">
        <RadicalSearchView />
      </View>
    );
  }

  // Kanji mode
  if (searchMode === "kanji") {
    return (
      <View className="flex-1 bg-background">
        {isSearching && (
          <View className="absolute inset-0 z-10 items-center justify-center" pointerEvents="none">
            <ActivityIndicator size="large" />
          </View>
        )}

        <ResultList
          search={query.trim()}
          data={kanjiResults}
          keyExtractor={(item) => item.literal}
          renderItem={({ item }) => <KanjiCard kanji={item} />}
          contentContainerStyle={{ paddingHorizontal: side, paddingBottom: 20, paddingTop: 8 }}
          ListEmptyComponent={
            failed ? (
              failed
            ) : query.trim() && !isSearching ? (
              <View className="items-center pt-10">
                <Text className="text-muted-foreground">No kanji found</Text>
              </View>
            ) : !query.trim() ? (
              <View className="items-center pt-10">
                <Text className="text-2xl">漢字</Text>
                <Text className="mt-2 text-muted-foreground">
                  Search by English meaning or Japanese reading
                </Text>
              </View>
            ) : null
          }
        />
      </View>
    );
  }

  // Names mode
  if (searchMode === "names") {
    if (!extendedDb) {
      return (
        <View className="flex-1 items-center justify-center bg-background">
          <Text className="text-2xl">名前</Text>
          <DataNotReady what="Name search" file="extended" />
        </View>
      );
    }

    const filterChips: { key: NameFilter; label: string }[] = [
      { key: "all", label: "All" },
      { key: "person", label: "People" },
      { key: "place", label: "Places" },
    ];

    return (
      <View className="flex-1 bg-background">
        {isSearching && (
          <View className="absolute inset-0 z-10 items-center justify-center" pointerEvents="none">
            <ActivityIndicator size="large" />
          </View>
        )}

        {/* Filter chips */}
        <View className="flex-row gap-2 pt-2 pb-1" style={{ paddingHorizontal: rowSide }}>
          {filterChips.map(({ key, label }) => (
            <Pressable
              key={key}
              onPress={() => setNameFilter(key)}
              selected={nameFilter === key}
              className={`rounded-full px-3 py-1 active:opacity-70 ${
                nameFilter === key ? "bg-primary" : "bg-secondary"
              }`}
            >
              <Text
                className={`text-sm font-medium ${
                  nameFilter === key ? "text-primary-foreground" : "text-foreground"
                }`}
              >
                {label}
              </Text>
            </Pressable>
          ))}
        </View>

        <ResultList
          search={`${nameFilter} ${query.trim()}`}
          data={nameResults}
          keyExtractor={(item) => `${item.id}`}
          renderItem={({ item }) => <NameCard name={item} />}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={{ paddingHorizontal: side, paddingBottom: 20, paddingTop: 8 }}
          ListEmptyComponent={
            failed ? (
              failed
            ) : query.trim() && !isSearching ? (
              <View className="items-center pt-10">
                <Text className="text-muted-foreground">No names found</Text>
              </View>
            ) : !query.trim() ? (
              <View className="items-center pt-10">
                <Text className="text-2xl">名前</Text>
                <Text className="mt-2 text-muted-foreground">Search Japanese names</Text>
              </View>
            ) : null
          }
        />
      </View>
    );
  }

  // Counter mode
  if (searchMode === "counter") {
    if (!extendedDb) {
      return (
        <View className="flex-1 items-center justify-center bg-background">
          <Text className="text-2xl">数え方</Text>
          <DataNotReady what="Counter search" file="extended" />
        </View>
      );
    }

    return (
      <View className="flex-1 bg-background">
        {isSearching && (
          <View className="absolute inset-0 z-10 items-center justify-center" pointerEvents="none">
            <ActivityIndicator size="large" />
          </View>
        )}

        <ResultList
          search={query.trim()}
          data={counterResults}
          keyExtractor={(item) => `${item.counterId}`}
          renderItem={({ item }) => <CounterCard counter={item} />}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={{ paddingHorizontal: side, paddingBottom: 20, paddingTop: 8 }}
          ListEmptyComponent={
            failed ? (
              failed
            ) : query.trim() && !isSearching ? (
              <View className="items-center pt-10">
                <Text className="text-muted-foreground">No counters found</Text>
              </View>
            ) : !query.trim() ? (
              <View className="items-center pt-10">
                <Text className="text-2xl">数え方</Text>
                <Text className="mt-2 text-muted-foreground">
                  Search counters by word, reading, or meaning
                </Text>
              </View>
            ) : null
          }
        />
      </View>
    );
  }

  // Normal mode
  return (
    <View className="flex-1 bg-background">
      {isSearching && (
        <View className="absolute inset-0 z-10 items-center justify-center" pointerEvents="none">
          <ActivityIndicator size="large" />
        </View>
      )}

      <SectionList
        ref={wordList}
        sections={sections}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        keyboardShouldPersistTaps="always"
        keyExtractor={(item, index) => {
          if ("gloss" in item) return `gloss-${item.gloss}-${index}`;
          return `${item.id}-${index}`;
        }}
        contentContainerStyle={{ paddingHorizontal: side, paddingBottom: 20, paddingTop: 8 }}
        stickySectionHeadersEnabled={false}
        initialNumToRender={15}
        windowSize={5}
        ListHeaderComponent={
          firstWord ? (
            <View className="pb-2">
              <Text className="px-1 text-muted-foreground">{`${noEntry} ${resultsFor}`}</Text>
              <SmallDictionaryNote />
            </View>
          ) : null
        }
        ListEmptyComponent={
          failed ? (
            failed
          ) : query.trim() && !isSearching ? (
            <View className="items-center pt-10">
              <Text className="text-muted-foreground">No results found</Text>
              <SmallDictionaryNote />
            </View>
          ) : !query.trim() ? (
            <View>
              <DictUpdateOffer isDismissible />
              <View className="items-center pt-10">
                <Text className="text-2xl">辞典</Text>
                <Text className="mt-2 text-muted-foreground">Type to search the dictionary</Text>
                <Examples />
              </View>
            </View>
          ) : null
        }
      />
    </View>
  );
}
