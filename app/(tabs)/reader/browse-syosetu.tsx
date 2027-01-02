import { countOf } from "@/lib/describe-count";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, ActivityIndicator } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useSearchInAddress } from "@/hooks/useSearchInAddress";
import { useTextParams } from "@/hooks/useTextParams";
import { Text } from "@/components/ui/text";
import { useResultsAnnouncement } from "@/hooks/useResultsAnnouncement";
import { Input } from "@/components/ui/input";
import { LoadFailed } from "@/components/LoadFailed";
import { PressableCard, CardTitle, CardDescription } from "@/components/ui/card";
import {
  areNovelsRefused,
  NOVELS_REFUSED,
  searchNovels,
  type NovelSearch,
  type SyosetuNovel,
} from "@/lib/syosetu-api";
import { nothingFound, whyNothingFound } from "@/lib/nothing-found";
import { useSidePadding } from "@/lib/use-container-width";

interface Found extends NovelSearch {
  query: string;
}

// Module-level cache so results survive remounts (back navigation)
let cached: Found | null = null;

export default function BrowseSyosetuScreen() {
  const side = useSidePadding("list");
  const rowSide = useSidePadding("list", "px-4");
  const router = useRouter();
  const params = useTextParams<{ q?: string }>();
  const initialQ = params.q ?? "";
  const [query, setQuery] = useState(initialQ);
  useSearchInAddress(query, setQuery);
  const [found, setFound] = useState<Found | null>(initialQ === cached?.query ? cached : null);
  const [searching, setSearching] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSearch = useRef(0);

  const doSearch = useCallback(async (q: string) => {
    const trimmed = q.trim();
    const search = ++latestSearch.current;
    setFailure(null);
    if (!trimmed) {
      setSearching(false);
      setFound((cached = null));
      return;
    }
    if (trimmed === cached?.query) {
      setSearching(false);
      setFound(cached);
      return;
    }
    setSearching(true);
    try {
      const answer = await searchNovels(trimmed);
      // An answer that was slow must not take the place of a later one.
      if (latestSearch.current !== search) return;
      setFound((cached = { query: trimmed, ...answer }));
    } catch (err) {
      if (latestSearch.current !== search) return;
      // What is listed answers another search.
      setFound(null);
      setFailure(`Search failed. ${err instanceof Error ? err.message : "Network error"}`);
    } finally {
      if (latestSearch.current === search) setSearching(false);
    }
  }, []);

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => doSearch(query), 400);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [query, doSearch]);

  const handleNovelPress = useCallback(
    (novel: SyosetuNovel) => {
      router.push(
        `/reader/novel-syosetu?ncode=${novel.ncode}&title=${encodeURIComponent(novel.title)}&writer=${encodeURIComponent(novel.writer)}`,
      );
    },
    [router],
  );

  useResultsAnnouncement(
    query,
    searching || !found ? null : found.total,
    undefined,
    whyNothingFound(query),
  );

  const renderItem = useCallback(
    ({ item }: { item: SyosetuNovel }) => {
      const status = item.isComplete ? "Complete" : "Ongoing";
      const chapters = countOf(item.totalChapters, "chapter");

      return (
        <PressableCard onPress={() => handleNovelPress(item)} className="mb-2">
          <View className="flex-1">
            <CardTitle numberOfLines={2}>{item.title}</CardTitle>
            <CardDescription numberOfLines={1}>
              {item.writer} · {chapters} · {status}
            </CardDescription>
          </View>
        </PressableCard>
      );
    },
    [handleNovelPress],
  );

  return (
    <View className="flex-1 bg-background">
      <View className="py-3" style={{ paddingHorizontal: rowSide }}>
        <Input
          placeholder="Search novels..."
          accessibilityLabel="Search novels"
          value={query}
          onChangeText={setQuery}
          returnKeyType="search"
          autoFocus
        />
        {areNovelsRefused ? (
          <Text className="mt-3 text-sm text-muted-foreground">{NOVELS_REFUSED}</Text>
        ) : null}
      </View>

      <FlashList
        // Another search starts at the top of its list.
        key={found?.query}
        data={found?.novels}
        keyExtractor={(item) => item.ncode}
        renderItem={renderItem}
        contentContainerStyle={{ paddingHorizontal: side }}
        ListHeaderComponent={
          searching ? (
            <View className="items-center py-8">
              <ActivityIndicator size="large" />
              <Text className="mt-2 text-muted-foreground">Searching...</Text>
            </View>
          ) : failure ? (
            <LoadFailed message={failure} onRetry={() => doSearch(query)} />
          ) : null
        }
        ListEmptyComponent={
          !searching && !failure ? (
            <View className="items-center py-16">
              <Text className="text-muted-foreground text-center">
                {found
                  ? nothingFound(found.query)
                  : 'Search Syosetu (小説家になろう), where authors publish novels that are free to read.\nTry "猫" or "魔法"'}
              </Text>
            </View>
          ) : null
        }
        ListFooterComponent={
          found && found.total > found.novels.length ? (
            <Text className="py-4 text-center text-muted-foreground">
              {`These are the ${found.novels.length} best rated of ${found.total} novels. Add a word to find others.`}
            </Text>
          ) : null
        }
      />
    </View>
  );
}
