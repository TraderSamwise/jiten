import React from "react";
import { View } from "react-native";
import { Check, X } from "@/lib/icons";

/**
 * Tells a right choice from a wrong one without green and red. In the corner of its button, where
 * it covers no text and nothing moves as it comes up. The button says it in its name.
 */
export function AnswerMark({ isRight }: { isRight: boolean }) {
  return (
    <View className="absolute right-2 top-1">
      {isRight ? (
        <Check size={16} className="text-success" />
      ) : (
        <X size={16} className="text-destructive" />
      )}
    </View>
  );
}
