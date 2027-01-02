import React from "react";
import { View } from "react-native";
import { Text } from "@/components/ui/text";

interface GameTallyProps {
  correct: number;
  /** Right with help, in the games that give it. */
  assisted?: number;
  wrong: number;
}

/** How a game went, in words. With large text it takes two lines on a narrow phone. */
export function GameTally({ correct, assisted = 0, wrong }: GameTallyProps) {
  return (
    <View className="flex-row flex-wrap items-center justify-center gap-x-3">
      <Text className="text-sm text-success">{correct} correct</Text>
      {assisted > 0 && <Text className="text-sm text-warning">{assisted} assisted</Text>}
      <Text className="text-sm text-destructive">{wrong} wrong</Text>
    </View>
  );
}
