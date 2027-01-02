import React from "react";
import { View } from "react-native";
import { readingAsWritten } from "@tradersamwise/jiten-reader-core";
import { Text } from "@/components/ui/text";
import { Badge } from "@/components/ui/badge";
import { PitchAccent } from "@/components/PitchAccent";
import {
  BOOKMARK_HIGHLIGHT_BLOCK_CLASS,
  BOOKMARK_HIGHLIGHT_CLASS,
  BOOKMARK_HIGHLIGHT_STYLE,
} from "@/lib/bookmark-styles";
import { displayKanjiForSurface } from "@/lib/entry-surface";
import { formatPartsOfSpeech, markOfSense } from "@/lib/sense-tags";
import { spellingOf } from "@/lib/word-spelling";
import { useBookmarkStore } from "@/stores/bookmarks";
import type { DictEntry } from "@/db/types";

interface EntrySummaryProps {
  entry: DictEntry;
  variant?: "default" | "compact";
  readingMode?: "all" | "primary-only";
  inlineMeta?: React.ReactNode;
  rightAccessory?: React.ReactNode;
  /** The text this entry was matched from, so a multi-spelling entry shows the one on the page. */
  surface?: string | null;
  /** Says which senses are derogatory, vulgar or slang. */
  showsMarks?: boolean;
}

export const EntrySummary = React.memo(function EntrySummary({
  entry,
  variant = "default",
  readingMode = "all",
  inlineMeta,
  rightAccessory,
  surface,
  showsMarks = false,
}: EntrySummaryProps) {
  const isBookmarked = useBookmarkStore((s) => s.bookmarkedIds.has(`e:${entry.id}`));
  const primaryKanji = displayKanjiForSurface(entry.kanji, surface);
  const primaryKana = readingAsWritten(
    primaryKanji ?? "",
    entry.kana.map(({ text }) => text),
  );
  const primaryGloss = entry.senses[0]?.glosses
    .filter((g) => g.lang === "eng")
    .map((g) => g.text)
    .join("; ");

  if (variant === "compact") {
    const spelling = spellingOf(entry);
    return (
      <View
        className={isBookmarked ? BOOKMARK_HIGHLIGHT_CLASS : undefined}
        style={isBookmarked ? BOOKMARK_HIGHLIGHT_STYLE : undefined}
      >
        <View className="max-w-full flex-row flex-wrap items-baseline gap-2">
          <Text className="shrink text-lg font-bold text-foreground">{spelling.text}</Text>
          {spelling.beside && (
            <Text className="shrink text-sm text-muted-foreground">{spelling.beside}</Text>
          )}
          {primaryGloss && (
            <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
              {primaryGloss}
            </Text>
          )}
        </View>
      </View>
    );
  }

  // default variant
  const displayKana = entry.kana
    .filter(
      (kana, index, all) => all.findIndex((candidate) => candidate.text === kana.text) === index,
    )
    .sort((a, b) => Number(b.text === primaryKana) - Number(a.text === primaryKana));
  const readingRows = displayKana.map((kana) => ({
    kana,
    accents: entry.pitchAccents.filter((pa) => pa.reading === kana.text),
  }));
  const leadReading = readingRows[0] ?? null;
  const stackedReadings = readingMode === "all" ? readingRows.slice(1) : [];
  const MAX_SENSES = 3;
  const sensesToShow = entry.senses.slice(0, MAX_SENSES);
  const hasMore = entry.senses.length > MAX_SENSES;

  return (
    <View>
      <View className="flex-row items-start justify-between gap-3">
        <View className="min-w-0 flex-1 gap-1">
          <View
            className={isBookmarked ? `min-w-0 ${BOOKMARK_HIGHLIGHT_BLOCK_CLASS}` : "min-w-0"}
            style={isBookmarked ? BOOKMARK_HIGHLIGHT_STYLE : undefined}
          >
            <View className="min-w-0 flex-row flex-wrap items-start gap-x-3 gap-y-1.5">
              {primaryKanji ? (
                <>
                  <Text className="text-2xl font-bold text-foreground">{primaryKanji}</Text>
                  {leadReading?.accents.length ? (
                    <View className="flex-row flex-wrap items-center gap-2">
                      {leadReading.accents.map((pa, i) => (
                        <PitchAccent key={i} accent={pa} fontSize={18} />
                      ))}
                    </View>
                  ) : primaryKana ? (
                    <Text className="text-base text-muted-foreground">{primaryKana}</Text>
                  ) : null}
                </>
              ) : leadReading?.accents.length ? (
                leadReading.accents.map((pa, i) => (
                  <PitchAccent key={i} accent={pa} fontSize={20} />
                ))
              ) : (
                <Text className="text-2xl font-bold text-foreground">{primaryKana}</Text>
              )}
              {entry.common && <Badge variant="common" label="common" />}
              {entry.jlptLevel != null && (
                <Badge variant="secondary" label={`N${entry.jlptLevel}`} />
              )}
              {inlineMeta}
            </View>
            {stackedReadings.length > 0 && (
              <View className="mt-1 flex-row flex-wrap items-center gap-x-3 gap-y-1">
                {stackedReadings.map(({ kana, accents: rowAccents }, i) => (
                  <View key={`${kana.text}-${i}`} className="flex-row flex-wrap items-center gap-2">
                    {rowAccents.length > 0 ? (
                      rowAccents.map((pa, j) => <PitchAccent key={j} accent={pa} />)
                    ) : (
                      <Text className="text-base text-muted-foreground">{kana.text}</Text>
                    )}
                  </View>
                ))}
              </View>
            )}
          </View>
        </View>
        {rightAccessory ? <View className="shrink-0">{rightAccessory}</View> : null}
      </View>
      {sensesToShow.map((sense, i) => {
        // The mark before the meaning, as the end of a long one is cut off.
        const mark = showsMarks ? ` ${markOfSense(sense.misc)}` : "";
        const sensePos = (formatPartsOfSpeech(sense.partOfSpeech).join(", ") + mark).trim();
        const senseGloss = sense.glosses
          .filter((g) => g.lang === "eng")
          .map((g) => g.text)
          .join("; ");
        if (!sensePos && !senseGloss) return null;
        return (
          <Text
            key={i}
            className={`${i === 0 ? "mt-1" : "mt-0.5"} text-sm text-foreground`}
            numberOfLines={2}
          >
            {sensesToShow.length > 1 && (
              <Text className="text-xs text-muted-foreground">{i + 1}. </Text>
            )}
            {sensePos && (
              <Text className="text-xs text-muted-foreground italic">
                {sensePos}
                {"   "}
              </Text>
            )}
            {senseGloss}
          </Text>
        );
      })}
      {hasMore && (
        <Text className="mt-0.5 text-xs text-muted-foreground">
          +{entry.senses.length - MAX_SENSES} more…
        </Text>
      )}
    </View>
  );
});
