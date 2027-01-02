import React from "react";
import { PressableCard } from "@/components/ui/card";
import { EntrySummary } from "@/components/EntrySummary";
import { Bookmark } from "@/lib/icons";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useTabRouter } from "@/lib/navigation";
import type { DictEntry } from "@/db/types";

interface EntryCardProps {
  entry: DictEntry;
  /** The spelling to head the card with, if not the entry's first. */
  surface?: string;
  showsMarks?: boolean;
}

export const EntryCard = React.memo(function EntryCard({
  entry,
  surface,
  showsMarks,
}: EntryCardProps) {
  const tabRouter = useTabRouter();
  const isBookmarked = useBookmarkStore((s) => s.bookmarkedIds.has(`e:${entry.id}`));
  const bookmarkAccessory = isBookmarked ? (
    <Bookmark size={16} className="text-primary fill-primary" />
  ) : undefined;

  return (
    <PressableCard className="mb-2" onPress={() => tabRouter.pushWord(entry.id)}>
      <EntrySummary
        entry={entry}
        readingMode="primary-only"
        rightAccessory={bookmarkAccessory}
        surface={surface}
        showsMarks={showsMarks}
      />
    </PressableCard>
  );
});
