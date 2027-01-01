import React from "react";
import { View } from "react-native";

import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Check, X } from "@/lib/icons";
import type { FillBlankOption } from "@/lib/fill-blank";

function choiceClass(state: "idle" | "correct" | "wrong" | "missed"): string {
  switch (state) {
    case "correct":
      return "border-green-500 bg-green-500/10";
    case "wrong":
      return "border-red-500 bg-red-500/10";
    // The right answer, revealed after a wrong pick
    case "missed":
      return "border-green-500";
    case "idle":
      return "border-border";
  }
}

function textClass(state: "idle" | "correct" | "wrong" | "missed"): string {
  if (state === "correct" || state === "missed") return "text-success";
  if (state === "wrong") return "text-destructive";
  return "text-foreground";
}

/** What the colours say, for a screen reader. */
const OUTCOMES = { idle: "", correct: "right", missed: "right", wrong: "wrong" };

export function ChoiceGrid({
  options,
  answerIndex,
  chosenIndex,
  showFurigana,
  onChoose,
}: {
  options: FillBlankOption[];
  answerIndex: number;
  /** Null until the player picks; locks the grid once set. */
  chosenIndex: number | null;
  showFurigana: boolean;
  onChoose: (index: number) => void;
}) {
  const answered = chosenIndex !== null;

  return (
    <View className="gap-3">
      {options.map((option, index) => {
        const state = !answered
          ? "idle"
          : index === answerIndex
            ? index === chosenIndex
              ? "correct"
              : "missed"
            : index === chosenIndex
              ? "wrong"
              : "idle";

        return (
          <Pressable
            key={`${option.word}-${index}`}
            onPress={() => onChoose(index)}
            disabled={answered}
            // The reading is there unseen as well.
            accessibilityLabel={[
              option.surface,
              (showFurigana || answered) && option.reading,
              OUTCOMES[state],
            ]
              .filter(Boolean)
              .join(", ")}
            className={`min-h-14 items-center justify-center rounded-lg border px-4 py-2 active:opacity-70 ${choiceClass(state)}`}
          >
            {/* Reserved even when hidden, so revealing readings doesn't resize the row */}
            <Text
              className={`text-xs ${showFurigana || answered ? "text-muted-foreground" : "text-transparent"}`}
            >
              {option.reading}
            </Text>
            <Text className={`text-xl font-medium ${textClass(state)}`}>{option.surface}</Text>
            {/* Beside the text, not in its row, so that nothing moves as it comes up. */}
            {OUTCOMES[state] !== "" && (
              <View className="absolute bottom-0 right-4 top-0 justify-center">
                {state === "wrong" ? (
                  <X size={20} className="text-destructive" />
                ) : (
                  <Check size={20} className="text-success" />
                )}
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}
