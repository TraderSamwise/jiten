import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, ActivityIndicator } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useSearchInAddress } from "@/hooks/useSearchInAddress";
import { useTextParams } from "@/hooks/useTextParams";
import { Text } from "@/components/ui/text";
import { useResultsAnnouncement } from "@/hooks/useResultsAnnouncement";
import { Input } from "@/components/ui/input";
import { LoadFailed } from "@/components/LoadFailed";
import { PressableCard, CardTitle, CardDescription } from "@/components/ui/card";
import { SwipeableRow, type SwipeAction } from "@/components/SwipeableRow";
import { Download, Trash2 } from "@/lib/icons";
import { useDownloadedBooks, type RemoteBook } from "@/hooks/useDownloadedBooks";
import { searchBooks, fetchBookContent, getAuthorName, type AozoraBook } from "@/lib/aozora-api";
import { nothingFound, whyNothingFound } from "@/lib/nothing-found";
import { useSidePadding } from "@/lib/use-container-width";

function toRemote(book: AozoraBook): RemoteBook {
  return {
    sourceId: String(book.bookId),
    title: book.title,
    author: getAuthorName(book),
    download: async () => {
      if (!book.xhtmlUrl) throw new Error("This book has no download URL.");
      return fetchBookContent(book.xhtmlUrl);
    },
  };
}

interface Found {
  query: string;
  books: AozoraBook[];
}

// Module-level cache so results survive remounts (back navigation)
let cached: Found | null = null;

export default function BrowseAozoraScreen() {
  const side = useSidePadding("list");
  const rowSide = useSidePadding("list", "px-4");
  const params = useTextParams<{ q?: string }>();
  const { copies, downloading, lookUp, open, save } = useDownloadedBooks("aozora");
  const initialQ = params.q ?? "";
  const [query, setQuery] = useState(initialQ);
  useSearchInAddress(query, setQuery);
  const [found, setFound] = useState<Found | null>(initialQ === cached?.query ? cached : null);
  const [searching, setSearching] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSearch = useRef(0);

  useEffect(() => {
    lookUp((found?.books ?? []).map(toRemote));
  }, [found, lookUp]);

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
      const books = await searchBooks(trimmed);
      // An answer that was slow must not take the place of a later one.
      if (latestSearch.current !== search) return;
      setFound((cached = { query: trimmed, books }));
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

  useResultsAnnouncement(
    query,
    searching || !found ? null : found.books.length,
    undefined,
    whyNothingFound(query),
  );

  const renderItem = useCallback(
    ({ item }: { item: AozoraBook }) => {
      const book = toRemote(item);
      const { author } = book;
      const isDownloading = downloading.has(book.sourceId);
      const isSaved = copies.get(book.sourceId)?.saved === 1;

      const actions: SwipeAction[] = isSaved
        ? [{ label: "Remove", icon: Trash2, color: "#dc2626", onPress: () => save(book, 0) }]
        : [
            {
              label: "Import",
              icon: Download,
              color: "#2563eb",
              onPress: () => save(book, 1),
            },
          ];

      return (
        <SwipeableRow actions={actions}>
          <PressableCard
            onPress={() => open(book)}
            className={`mb-2 ${isSaved ? "bg-primary/5" : ""}`}
            disabled={isDownloading}
          >
            <View className="flex-row items-center">
              <View className="flex-1">
                <CardTitle numberOfLines={2}>{item.title}</CardTitle>
                {author ? <CardDescription numberOfLines={1}>{author}</CardDescription> : null}
              </View>
              {isDownloading && <ActivityIndicator className="ml-2" />}
            </View>
          </PressableCard>
        </SwipeableRow>
      );
    },
    [downloading, copies, open, save],
  );

  return (
    <View className="flex-1 bg-background">
      <View className="py-3" style={{ paddingHorizontal: rowSide }}>
        <Input
          placeholder="Search title or author..."
          accessibilityLabel="Search title or author"
          value={query}
          onChangeText={setQuery}
          returnKeyType="search"
          autoFocus
        />
      </View>

      <FlashList
        // Another search starts at the top of its list.
        key={found?.query}
        data={found?.books}
        keyExtractor={(item) => String(item.bookId)}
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
                  : 'Search Aozora Bunko for free Japanese ebooks.\nTry "吾輩は猫である" or "夏目漱石"'}
              </Text>
            </View>
          ) : null
        }
      />
    </View>
  );
}
