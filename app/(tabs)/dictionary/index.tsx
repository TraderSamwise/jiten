import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, SectionList, ActivityIndicator, Pressable, ScrollView } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Text } from "@/components/ui/text";
import { EntryCard } from "@/components/EntryCard";
import { GlossGroupCard } from "@/components/GlossGroupCard";
import { KanjiCard } from "@/components/KanjiCard";
import { NameCard } from "@/components/NameCard";
import { CounterCard } from "@/components/CounterCard";
import { useSearchStore } from "@/stores/search";
import { useDatabase } from "@/db/provider";
import { searchDictionary } from "@/db/search";
import { searchNames, type NameFilter } from "@/db/name-search";
import { searchCounters } from "@/db/counter-search";
import {
  searchKanjiByMeaningAsync,
  searchKanjiByReadingAsync,
  searchByRadicalsAsync,
  getAllRadicalsAsync,
  getKanjiAsync,
} from "@/db/kanji-search";
import { groupByGloss } from "@/lib/gloss-groups";
import type { DictEntry, GlossGroup, KanjiCharacter, NameEntry, CounterEntry } from "@/db/types";

interface Section {
  title: string;
  type: "words" | "definitions";
  data: (DictEntry | GlossGroup)[];
}

function isSingleKanji(input: string): boolean {
  if ([...input].length !== 1) return false;
  const c = input.codePointAt(0)!;
  return (
    (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0xf900 && c <= 0xfaff)
  );
}

function isAsciiInput(input: string): boolean {
  for (const ch of input) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

// ─── Radical Mode View ───

function RadicalSearchView() {
  const { dictDb, isReady } = useDatabase();
  const selectedRadicals = useSearchStore((s) => s.selectedRadicals);
  const toggleRadical = useSearchStore((s) => s.toggleRadical);
  const kanjiResults = useSearchStore((s) => s.kanjiResults);
  const setKanjiResults = useSearchStore((s) => s.setKanjiResults);
  const isSearching = useSearchStore((s) => s.isSearching);
  const setIsSearching = useSearchStore((s) => s.setIsSearching);
  const [allRadicals, setAllRadicals] = useState<string[]>([]);

  useEffect(() => {
    if (!dictDb || !isReady) return;
    getAllRadicalsAsync(dictDb)
      .then(setAllRadicals)
      .catch(() => {});
  }, [dictDb, isReady]);

  useEffect(() => {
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
      .catch(() => show([]));
    return () => {
      dropped = true;
    };
  }, [dictDb, isReady, selectedRadicals]);

  return (
    <View className="flex-1">
      {/* Radical grid */}
      <ScrollView
        className="max-h-48 border-b border-border"
        contentContainerStyle={{ padding: 12, flexDirection: "row", flexWrap: "wrap", gap: 6 }}
      >
        {allRadicals.map((r) => {
          const selected = selectedRadicals.includes(r);
          return (
            <Pressable
              key={r}
              onPress={() => toggleRadical(r)}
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

      {/* Results */}
      {isSearching && (
        <View className="absolute inset-0 z-10 items-center justify-center" pointerEvents="none">
          <ActivityIndicator size="large" />
        </View>
      )}

      <FlashList
        data={kanjiResults}
        keyExtractor={(item) => item.literal}
        renderItem={({ item }) => <KanjiCard kanji={item} />}
        keyboardShouldPersistTaps="always"
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 20, paddingTop: 8 }}
        ListEmptyComponent={
          selectedRadicals.length > 0 && !isSearching ? (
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
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchGenRef = useRef(0);
  /** For a search that the field, the mode or the dictionary has moved on from. */
  const dropSearch = useCallback(() => {
    searchGenRef.current++;
    if (debounceRef.current) clearTimeout(debounceRef.current);
  }, []);
  // The flag is shared with a dictionary screen below this one, whose search has ended.
  useEffect(() => () => setIsSearching(false), [setIsSearching]);
  const router = useRouter();
  const params = useLocalSearchParams<{ q?: string }>();
  const initializedRef = useRef(false);

  // Seed store from URL query param on mount (for deep links)
  useEffect(() => {
    if (!initializedRef.current && params.q && !query) {
      setQuery(params.q);
    }
    initializedRef.current = true;
  }, []);

  // Normal mode search
  useEffect(() => {
    if (searchMode !== "normal") return;
    if (!dictDb || !isReady) return;

    if (!query.trim()) {
      setResults({ japanese: [], english: [] });
      setIsSearching(false);
      router.setParams({ q: "" });
      return;
    }

    const gen = searchGenRef.current;
    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const searchResults = await searchDictionary(dictDb, query, 50, extendedDb);
        if (gen !== searchGenRef.current) return;
        setResults(searchResults);
      } catch (err) {
        if (gen !== searchGenRef.current) return;
        console.error("Search error:", err);
        setResults({ japanese: [], english: [] });
      }
      setIsSearching(false);
      router.setParams(query.trim() ? { q: query.trim() } : { q: "" });
    }, 200);

    return dropSearch;
  }, [dictDb, extendedDb, isReady, query, searchMode]);

  // Kanji mode search
  useEffect(() => {
    if (searchMode !== "kanji") return;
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
          console.error("Kanji lookup error:", err);
          setKanjiResults([]);
        });
      return dropSearch;
    }

    const gen = searchGenRef.current;
    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const results = isAsciiInput(trimmed)
          ? await searchKanjiByMeaningAsync(dictDb, trimmed)
          : await searchKanjiByReadingAsync(dictDb, trimmed);
        if (gen !== searchGenRef.current) return;
        setKanjiResults(results);
      } catch (err) {
        if (gen !== searchGenRef.current) return;
        console.error("Kanji search error:", err);
        setKanjiResults([]);
      }
    }, 200);

    return dropSearch;
  }, [dictDb, isReady, query, searchMode]);

  // Names mode search
  useEffect(() => {
    if (searchMode !== "names") return;
    if (!extendedDb || !isReady) return;

    const trimmed = query.trim();
    if (!trimmed) {
      setNameResults([]);
      return;
    }

    const gen = searchGenRef.current;
    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const results = await searchNames(extendedDb, trimmed, 30, nameFilter);
        if (gen !== searchGenRef.current) return;
        setNameResults(results);
      } catch (err) {
        if (gen !== searchGenRef.current) return;
        console.error("Name search error:", err);
        setNameResults([]);
      }
    }, 200);

    return dropSearch;
  }, [extendedDb, isReady, query, searchMode, nameFilter]);

  // Counter mode search
  useEffect(() => {
    if (searchMode !== "counter") return;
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
        const results = await searchCounters(extendedDb, trimmed);
        if (gen !== searchGenRef.current) return;
        setCounterResults(results);
      } catch (err) {
        if (gen !== searchGenRef.current) return;
        console.error("Counter search error:", err);
        setCounterResults([]);
      }
    }, 200);

    return dropSearch;
  }, [extendedDb, isReady, query, searchMode]);

  const sections = useMemo<Section[]>(() => {
    if (searchMode !== "normal") return [];
    const s: Section[] = [];
    if (results.englishMatches && results.englishMatches.length > 0) {
      const groups = groupByGloss(results.englishMatches);
      s.push({ title: "Definitions", type: "definitions", data: groups });
    } else if (results.japanese.length > 0) {
      s.push({ title: "Words", type: "words", data: results.japanese });
    }
    return s;
  }, [results, searchMode]);

  const hasBothSections = sections.length > 1;

  const renderItem = useCallback(
    ({ item, section }: { item: DictEntry | GlossGroup; section: Section }) => {
      if (section.type === "definitions") {
        return <GlossGroupCard group={item as GlossGroup} />;
      }
      return <EntryCard entry={item as DictEntry} />;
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

        <FlashList
          data={kanjiResults}
          keyExtractor={(item) => item.literal}
          renderItem={({ item }) => <KanjiCard kanji={item} />}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 20, paddingTop: 8 }}
          ListEmptyComponent={
            query.trim() && !isSearching ? (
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
        <View className="flex-1 items-center justify-center bg-background px-8">
          <Text className="text-2xl">名前</Text>
          <Text className="mt-2 text-center text-muted-foreground">
            Name search will be available once extended data finishes downloading.
          </Text>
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
        <View className="flex-row gap-2 px-4 pt-2 pb-1">
          {filterChips.map(({ key, label }) => (
            <Pressable
              key={key}
              onPress={() => setNameFilter(key)}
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

        <FlashList
          data={nameResults}
          keyExtractor={(item) => `${item.id}`}
          renderItem={({ item }) => <NameCard name={item} />}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 20, paddingTop: 8 }}
          ListEmptyComponent={
            query.trim() && !isSearching ? (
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
        <View className="flex-1 items-center justify-center bg-background px-8">
          <Text className="text-2xl">数え方</Text>
          <Text className="mt-2 text-center text-muted-foreground">
            Counter search will be available once extended data finishes downloading.
          </Text>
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

        <FlashList
          data={counterResults}
          keyExtractor={(item) => `${item.counterId}`}
          renderItem={({ item }) => <CounterCard counter={item} />}
          keyboardShouldPersistTaps="always"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 20, paddingTop: 8 }}
          ListEmptyComponent={
            query.trim() && !isSearching ? (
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
        sections={sections}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        keyboardShouldPersistTaps="always"
        keyExtractor={(item, index) => {
          if ("gloss" in item) return `gloss-${item.gloss}-${index}`;
          return `${(item as DictEntry).id}-${index}`;
        }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 20, paddingTop: 8 }}
        stickySectionHeadersEnabled={false}
        initialNumToRender={15}
        windowSize={5}
        ListEmptyComponent={
          query.trim() && !isSearching ? (
            <View className="items-center pt-10">
              <Text className="text-muted-foreground">No results found</Text>
            </View>
          ) : !query.trim() ? (
            <View className="items-center pt-10">
              <Text className="text-2xl">辞典</Text>
              <Text className="mt-2 text-muted-foreground">Type to search the dictionary</Text>
            </View>
          ) : null
        }
      />
    </View>
  );
}
