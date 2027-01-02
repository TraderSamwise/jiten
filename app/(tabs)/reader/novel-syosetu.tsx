import React, { useCallback, useEffect, useState } from "react";
import { View, SectionList, ActivityIndicator } from "react-native";
import { Text } from "@/components/ui/text";
import { LoadFailed } from "@/components/LoadFailed";
import { PressableCard, CardTitle, CardDescription } from "@/components/ui/card";
import { SwipeableRow, type SwipeAction } from "@/components/SwipeableRow";
import { Download, RefreshCw, Trash2 } from "@/lib/icons";
import { useTextParams } from "@/hooks/useTextParams";
import { useDownloadedBooks, type RemoteBook } from "@/hooks/useDownloadedBooks";
import {
  fetchTableOfContents,
  fetchChapterText,
  type SyosetuTocSection,
  type SyosetuChapter,
} from "@/lib/syosetu-api";
import { useSidePadding } from "@/lib/use-container-width";

export default function NovelSyosetuScreen() {
  const side = useSidePadding("list");
  const rowSide = useSidePadding("list", "px-4");
  const { ncode, title, writer } = useTextParams<{
    ncode: string;
    title: string;
    writer: string;
  }>();
  const { copies, downloading, lookUp, open, downloadAgain, save } = useDownloadedBooks("syosetu");

  const [sections, setSections] = useState<SyosetuTocSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!ncode) return;
    let cancelled = false;
    (async () => {
      try {
        const toc = await fetchTableOfContents(ncode);
        if (!cancelled) setSections(toc);
      } catch (err) {
        if (!cancelled) {
          const reason = err instanceof Error ? err.message : "Network error";
          setFailure(`Failed to load chapters. ${reason}`);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ncode, attempt]);

  function retry() {
    setFailure(null);
    setLoading(true);
    setAttempt((count) => count + 1);
  }

  const toRemote = useCallback(
    (chapter: SyosetuChapter): RemoteBook => ({
      sourceId: `${ncode}/${chapter.number}`,
      title: chapter.number === 0 ? title : `${title} — ${chapter.title}`,
      titleEnd: chapter.number === 0 ? "" : ` — ${chapter.title}`,
      numberedAt: chapter.numberedAt,
      revisedAt: chapter.revisedAt,
      author: writer ?? "",
      download: async () => {
        const text = await fetchChapterText(ncode, chapter.number);
        if (!text) throw new Error("No text content found for this chapter.");
        return text;
      },
    }),
    [ncode, title, writer],
  );

  useEffect(() => {
    lookUp(sections.flatMap((section) => section.chapters.map(toRemote)));
  }, [sections, toRemote, lookUp]);

  const sectionListData = sections.map((section) => ({
    title: section.volumeTitle,
    data: section.chapters,
  }));

  const renderItem = useCallback(
    ({ item }: { item: SyosetuChapter }) => {
      const book = toRemote(item);
      const isDownloading = downloading.has(book.sourceId);
      const copy = copies.get(book.sourceId);
      const isSaved = copy?.saved === 1;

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
      if (copy?.isOutdated) {
        actions.unshift({
          label: "Download again",
          icon: RefreshCw,
          color: "#2563eb",
          onPress: () => downloadAgain(book),
        });
      }

      return (
        <SwipeableRow actions={actions}>
          <PressableCard
            onPress={() => open(book)}
            className={`mb-1 ${isSaved ? "bg-primary/5" : ""}`}
            disabled={isDownloading}
          >
            <View className="flex-row items-center">
              <Text className="text-muted-foreground mr-3 w-8 text-right">{item.number || ""}</Text>
              <View className="flex-1">
                <CardTitle numberOfLines={2} className="text-base">
                  {item.title}
                </CardTitle>
                {copy?.isOutdated && (
                  <CardDescription>Revised since you downloaded it</CardDescription>
                )}
              </View>
              {isDownloading && <ActivityIndicator className="ml-2" />}
            </View>
          </PressableCard>
        </SwipeableRow>
      );
    },
    [downloading, copies, toRemote, open, downloadAgain, save],
  );

  const renderSectionHeader = useCallback(({ section }: { section: { title: string | null } }) => {
    if (!section.title) return null;
    return (
      <View className="px-4 py-2 bg-background">
        <Text className="text-sm font-semibold text-muted-foreground">{section.title}</Text>
      </View>
    );
  }, []);

  if (!ncode) {
    return (
      <View className="flex-1 bg-background items-center justify-center p-6">
        <Text className="text-muted-foreground">This link does not name a novel.</Text>
      </View>
    );
  }

  if (loading) {
    return (
      <View className="flex-1 bg-background items-center justify-center">
        <ActivityIndicator size="large" />
        <Text className="mt-2 text-muted-foreground">Loading chapters...</Text>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <View className="py-3" style={{ paddingHorizontal: rowSide }}>
        <Text className="text-lg font-bold" numberOfLines={2}>
          {title}
        </Text>
        {writer ? <Text className="text-sm text-muted-foreground">{writer}</Text> : null}
      </View>

      <SectionList
        sections={sectionListData}
        keyExtractor={(item) => String(item.number)}
        renderItem={renderItem}
        renderSectionHeader={renderSectionHeader}
        contentContainerStyle={{ paddingHorizontal: side, paddingBottom: 32 }}
        ListEmptyComponent={failure ? <LoadFailed message={failure} onRetry={retry} /> : null}
      />
    </View>
  );
}
