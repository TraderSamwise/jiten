import React from "react";
import { View, ActivityIndicator } from "react-native";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Check, X, ChevronLeft, ChevronRight } from "@/lib/icons";
import { EntrySummary } from "@/components/EntrySummary";
import { ConfusionClusters } from "@/components/ConfusionClusters";
import { LoadFailed } from "@/components/LoadFailed";
import {
  accuracyOf,
  practiceModeLabel,
  type DaySessionDetail,
  type DayEntryResult,
  type ConfusionCluster,
} from "@/lib/practice-stats";
import { shiftDay } from "@/lib/day-boundary";
import type { DictEntry } from "@/db/types";

interface DayReviewDetailProps {
  /** The logical day it is now. */
  today: string;
  day: string;
  sessions: DaySessionDetail[];
  entries: Map<number, DictEntry>;
  loading: boolean;
  /** Why the day could not be loaded. */
  failure?: string | null;
  onRetry?: () => void;
  onNavigateDay: (day: string) => void;
  onClose: () => void;
  onPressEntry: (entryId: number) => void;
  onPressKanji: (literal: string) => void;
  confusionClusters?: ConfusionCluster[];
}

function formatDayHeader(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === shiftDay(today, -1)) return "Yesterday";
  const date = new Date(day + "T00:00:00");
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const remainMin = minutes % 60;
    return remainMin > 0 ? `${hours}h ${remainMin}m` : `${hours}h`;
  }
  return `${minutes}m`;
}

export function DayReviewDetail({
  today,
  day,
  sessions,
  entries,
  loading,
  failure,
  onRetry = () => {},
  onNavigateDay,
  onClose,
  onPressEntry,
  onPressKanji,
  confusionClusters,
}: DayReviewDetailProps) {
  const isToday = day === today;

  function navigatePrev() {
    onNavigateDay(shiftDay(day, -1));
  }

  function navigateNext() {
    if (isToday) return;
    onNavigateDay(shiftDay(day, 1));
  }

  const totalReviews = sessions.reduce((sum, s) => sum + s.totalItems, 0);
  const accuracy = accuracyOf({
    answers: totalReviews,
    helped: sessions.reduce((sum, s) => sum + s.helpedCount, 0),
    correct: sessions.reduce((sum, s) => sum + s.correctCount, 0),
  });
  const totalDuration = sessions.reduce((sum, s) => sum + (s.durationMs ?? 0), 0);

  return (
    <View>
      {/* Day navigation header */}
      <View className="flex-row items-center justify-between mb-2">
        <Pressable
          onPress={navigatePrev}
          className="p-1"
          hitSlop={8}
          accessibilityLabel="Previous day"
        >
          <ChevronLeft size={20} className="text-foreground" />
        </Pressable>
        <Pressable onPress={onClose} accessibilityLabel={`Close ${formatDayHeader(day, today)}`}>
          <Text className="text-base font-semibold text-foreground">
            {formatDayHeader(day, today)}
          </Text>
        </Pressable>
        <Pressable
          onPress={navigateNext}
          className="p-1"
          hitSlop={8}
          disabled={isToday}
          accessibilityLabel="Next day"
        >
          <ChevronRight size={20} className={isToday ? "text-muted" : "text-foreground"} />
        </Pressable>
      </View>

      {loading ? (
        <ActivityIndicator className="py-4" />
      ) : failure ? (
        <LoadFailed message={failure} onRetry={onRetry} />
      ) : sessions.length === 0 ? (
        <Text className="text-sm text-muted-foreground text-center py-4">
          No reviews on this day
        </Text>
      ) : (
        <>
          {/* Day summary */}
          <Text className="text-xs text-muted-foreground text-center mb-3">
            {totalReviews} review{totalReviews !== 1 ? "s" : ""}
            {accuracy === null ? "" : ` · ${Math.round(accuracy * 100)}%`}
            {totalDuration > 0 ? ` · ${formatDuration(totalDuration)}` : ""}
          </Text>

          {/* Sessions */}
          <View className="gap-3">
            {sessions.map((session, idx) => {
              return (
                <View key={session.sessionId ?? `ungrouped-${idx}`}>
                  {/* Session header */}
                  <View className="flex-row items-center gap-2 mb-1">
                    <View className="bg-muted px-2 py-0.5 rounded">
                      <Text className="text-xs text-foreground">
                        {practiceModeLabel(session.practiceMode)}
                      </Text>
                    </View>
                    {session.startedAt && (
                      <Text className="text-xs text-muted-foreground">
                        {formatTime(session.startedAt)}
                      </Text>
                    )}
                    <Text className="text-xs text-muted-foreground flex-1 text-right">
                      {describeResult(session)}
                    </Text>
                  </View>

                  {session.isElsewhere && (
                    <Text className="text-xs text-muted-foreground px-1 py-1.5">
                      Studied on another device, where you can see the words.
                    </Text>
                  )}

                  {/* Entry rows */}
                  <View className="gap-0.5">
                    {session.entries.map((entry) => (
                      <EntryRow
                        key={`${entry.entryId}-${entry.kanjiLiteral}`}
                        result={entry}
                        dictEntry={
                          entry.kanjiLiteral == null ? entries.get(entry.entryId) : undefined
                        }
                        onPress={() => {
                          if (entry.kanjiLiteral) onPressKanji(entry.kanjiLiteral);
                          else onPressEntry(entry.entryId);
                        }}
                      />
                    ))}
                  </View>
                </View>
              );
            })}
          </View>

          {/* Mix-ups section */}
          {confusionClusters && confusionClusters.length > 0 && (
            <View className="mt-3 pt-3 border-t border-border">
              <Text className="text-xs font-semibold text-muted-foreground mb-2">Mix-ups</Text>
              <ConfusionClusters
                clusters={confusionClusters}
                entries={entries}
                onPressEntry={onPressEntry}
                onPressKanji={onPressKanji}
              />
            </View>
          )}
        </>
      )}
    </View>
  );
}

/** "7/8 (88%)", "7/8 (88%) · 2 with help" or "2 with help". */
function describeResult({ totalItems, helpedCount, correctCount }: DaySessionDetail): string {
  const accuracy = accuracyOf({
    answers: totalItems,
    helped: helpedCount,
    correct: correctCount,
  });
  const parts = [
    accuracy !== null &&
      `${correctCount}/${totalItems - helpedCount} (${Math.round(accuracy * 100)}%)`,
    helpedCount > 0 && `${helpedCount} with help`,
  ];
  return parts.filter(Boolean).join(" · ");
}

function EntryRow({
  result,
  dictEntry,
  onPress,
}: {
  result: DayEntryResult;
  dictEntry?: DictEntry;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} className="flex-row items-center gap-2 py-1.5 px-1">
      <View
        role="img"
        collapsable={false} // or the phones leave this view out, and its label with it
        accessibilityLabel={
          !result.correct ? "Wrong" : result.assisted ? "Right with help" : "Right"
        }
      >
        {result.correct && !result.assisted ? (
          <Check size={14} className="text-success" />
        ) : result.correct && result.assisted ? (
          <Check size={14} className="text-warning" />
        ) : (
          <X size={14} className="text-destructive" />
        )}
      </View>
      <View className="flex-1">
        {result.kanjiLiteral ? (
          <Text className="text-base text-foreground">{result.kanjiLiteral}</Text>
        ) : dictEntry ? (
          <EntrySummary entry={dictEntry} variant="compact" />
        ) : (
          <Text className="text-sm text-muted-foreground">#{result.entryId}</Text>
        )}
        {!result.correct && result.lastTypedAnswer && (
          <Text className="text-xs text-destructive ml-5">typed: {result.lastTypedAnswer}</Text>
        )}
      </View>
      {result.avgResponseMs != null && (
        <Text className="text-xs text-muted-foreground">
          {(result.avgResponseMs / 1000).toFixed(1)}s
        </Text>
      )}
    </Pressable>
  );
}
