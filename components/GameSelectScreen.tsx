import React from "react";
import { ScrollView } from "react-native";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { isClosedUserDbConnectionError, isUserDbError } from "@/db/db-errors";
import { useSingleRun } from "@/hooks/useSingleRun";
import { alert } from "@/lib/confirm";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { WordFilterMode } from "@/hooks/useWordFilter";
import { useSidePadding } from "@/lib/use-container-width";

interface GameSelectScreenProps {
  title: string;
  subtitle?: string;
  wordFilter: {
    reviewCount: number;
    learnCount: number;
    allCount: number;
  };
  selectedFilter: WordFilterMode;
  onFilterChange: (filter: WordFilterMode) => void;
  onStart: () => void | Promise<void>;
  disabled?: boolean;
  minEntries?: number;
  children?: React.ReactNode;
}

export function GameSelectScreen({
  title,
  subtitle,
  wordFilter,
  selectedFilter,
  onFilterChange,
  onStart,
  disabled,
  minEntries = 1,
  children,
}: GameSelectScreenProps) {
  const side = useSidePadding("form", "px-6");
  const filteredCount =
    selectedFilter === "review"
      ? wordFilter.reviewCount
      : selectedFilter === "learn"
        ? wordFilter.learnCount
        : wordFilter.allCount;

  const notEnough = filteredCount < minEntries;

  const start = useSingleRun(async () => {
    try {
      await onStart();
    } catch (err) {
      console.error("could not start the game:", err);
      // Another window has the database, or its account has left, or it is broken: that is told already.
      if (isClosedUserDbConnectionError(err) || isUserDbError(err)) return;
      alert("Game not started", "The words could not be loaded. Please try again.");
    }
  });

  return (
    <ScrollView
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: "center",
        paddingHorizontal: side,
        paddingVertical: 16,
      }}
      keyboardShouldPersistTaps="handled"
      alwaysBounceVertical={false}
    >
      <Text
        className={`text-xl font-bold text-foreground text-center ${subtitle ? "mb-2" : "mb-6"}`}
      >
        {title}
      </Text>
      {subtitle && (
        <Text className="text-sm text-muted-foreground text-center mb-6">{subtitle}</Text>
      )}

      <Text className="text-base font-semibold text-foreground mb-3">Words</Text>
      <SegmentedControl
        options={[
          { value: "review" as WordFilterMode, label: `Review (${wordFilter.reviewCount})` },
          { value: "learn" as WordFilterMode, label: `Learn (${wordFilter.learnCount})` },
          { value: "all" as WordFilterMode, label: `All (${wordFilter.allCount})` },
        ]}
        label="Words"
        value={selectedFilter}
        onChange={onFilterChange}
        fullWidth
        className="mb-6"
      />

      {notEnough && (
        <Text className="text-sm text-destructive text-center mb-4">
          Need at least {minEntries} {minEntries === 1 ? "entry" : "entries"} to play
        </Text>
      )}

      {children}

      <Button label="Start" onPress={start} disabled={disabled || notEnough} />
    </ScrollView>
  );
}
