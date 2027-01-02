import React from "react";
import { View, Image } from "react-native";
import { PressableCard, CardTitle, CardDescription } from "@/components/ui/card";
import { ProgressBar } from "@/components/ProgressBar";
import { countOf } from "@/lib/describe-count";
import type { Book } from "@/db/types";
import { siteOf } from "@/lib/web-address";
import { useFeature } from "@/stores/flags";

const SOURCES: Record<string, string> = {
  aozora: "Aozora Bunko",
  syosetu: "Syosetu",
  import: "Your file",
};

interface BookCardProps {
  book: Book;
  onPress: () => void;
}

export const BookCard = React.memo(function BookCard({ book, onPress }: BookCardProps) {
  const site = siteOf(book.sourceUrl);
  const hasSyosetu = useFeature("syosetu");
  const isSourceShown = book.source !== "article" && (book.source !== "syosetu" || hasSyosetu);
  const progress = book.readComplete
    ? 100
    : book.totalChars > 0
      ? // All of it only once the last page was reached.
        Math.min(99, Math.round((book.charOffset / book.totalChars) * 100))
      : 0;
  const lastRead = book.lastReadAt ? new Date(book.lastReadAt).toLocaleDateString() : null;

  return (
    <PressableCard onPress={onPress} className="mb-2 overflow-hidden">
      {book.imageUrl ? (
        <View className="flex-row">
          <Image
            source={{ uri: book.imageUrl }}
            className="w-16 h-16 rounded-md mr-3"
            resizeMode="cover"
          />
          <View className="flex-1 justify-center">
            <CardTitle numberOfLines={2}>{book.title}</CardTitle>
            {site ? (
              <CardDescription numberOfLines={1} className="text-xs">
                {site}
              </CardDescription>
            ) : null}
          </View>
        </View>
      ) : (
        <>
          <CardTitle numberOfLines={1}>{book.title}</CardTitle>
          {book.author ? <CardDescription numberOfLines={1}>{book.author}</CardDescription> : null}
          {site ? (
            <CardDescription numberOfLines={1} className="text-xs">
              {site}
            </CardDescription>
          ) : null}
        </>
      )}
      <View className="flex-row flex-wrap items-center gap-1.5 mt-1.5">
        {lastRead && (
          <View className="rounded-full bg-muted px-2 py-0.5">
            <CardDescription className="text-xs">{lastRead}</CardDescription>
          </View>
        )}
        {isSourceShown && (
          <View className="rounded-full bg-muted px-2 py-0.5">
            <CardDescription className="text-xs">
              {SOURCES[book.source] ?? book.source}
            </CardDescription>
          </View>
        )}
        {(book.readComplete || book.totalChars > 0) && (
          <>
            <View className="flex-1" />
            <View className="rounded-full bg-muted px-2 py-0.5">
              <CardDescription className="text-xs">
                {book.totalChars > 0
                  ? (() => {
                      const charsPerPage = 500;
                      const totalPages = Math.ceil(book.totalChars / charsPerPage);
                      if (progress === 0) return countOf(totalPages, "page");
                      const currentPage = Math.round((progress / 100) * totalPages);
                      return `${progress}% ≈ ${currentPage} / ${countOf(totalPages, "page")}`;
                    })()
                  : `${progress}%`}
              </CardDescription>
            </View>
          </>
        )}
      </View>
      {progress > 0 && <ProgressBar percent={progress} />}
    </PressableCard>
  );
});
