import React from "react";
import { ScrollView, View } from "react-native";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { accuracyOf } from "@/lib/connect-game/scoring";
import type { GameState } from "@/lib/connect-game/types";
import { useSidePadding } from "@/lib/use-container-width";

interface GameOverScreenProps {
  state: GameState;
  endedAt: number;
  /** Null if there was none, undefined while that is not known. */
  previousBest?: number | null;
  onPlayAgain: () => void;
  onReturn: () => void;
}

export function GameOverScreen({
  state,
  endedAt,
  previousBest,
  onPlayAgain,
  onReturn,
}: GameOverScreenProps) {
  const side = useSidePadding("form", "px-6");
  const durationMs = Math.max(0, endedAt - state.startedAt);
  const durationSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(durationSeconds / 60);
  const seconds = durationSeconds % 60;
  const accuracy = accuracyOf(state);
  const isNewHighScore = previousBest !== undefined && state.score > (previousBest ?? 0);

  return (
    <ScrollView
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: "center",
        paddingHorizontal: side,
        paddingVertical: 16,
      }}
      alwaysBounceVertical={false}
    >
      <Text className="text-3xl font-bold text-foreground text-center mb-2">Game Over</Text>

      {state.mode === "timed" ? (
        <Text className="text-base text-muted-foreground text-center mb-6">
          {state.timeRemaining > 0 ? "Game ended" : "Time's up!"}
        </Text>
      ) : state.mode === "zen" ? (
        <Text className="text-base text-muted-foreground text-center mb-6">Good session!</Text>
      ) : (
        <Text className="text-base text-muted-foreground text-center mb-6">
          {state.lives > 0 ? "Game ended" : "Out of lives"}
        </Text>
      )}

      {/* Final score */}
      <View className="items-center mb-6">
        <Text className="text-5xl font-bold text-primary">{state.score}</Text>
        <Text className="text-sm text-muted-foreground mt-1">points</Text>
        {isNewHighScore && (
          <Text className="text-base font-bold text-warning mt-2">New High Score!</Text>
        )}
        {previousBest != null && !isNewHighScore && (
          <Text className="text-sm text-muted-foreground mt-1">
            Best: {previousBest.toLocaleString()}
          </Text>
        )}
      </View>

      {/* Stats grid */}
      <View className="gap-3 mb-8">
        <View className="flex-row justify-between">
          <Text className="text-base text-muted-foreground">Matches</Text>
          <Text className="text-base font-semibold text-foreground">{state.matchesMade}</Text>
        </View>
        <View className="flex-row justify-between">
          <Text className="text-base text-muted-foreground">Pairs / Triples</Text>
          <Text className="text-base font-semibold text-foreground">
            {state.pairsMade} / {state.triplesMade}
          </Text>
        </View>
        <View className="flex-row justify-between">
          <Text className="text-base text-muted-foreground">Best combo</Text>
          <Text className="text-base font-semibold text-warning">{state.maxCombo}</Text>
        </View>
        <View className="flex-row justify-between">
          <Text className="text-base text-muted-foreground">Accuracy</Text>
          <Text className="text-base font-semibold text-foreground">
            {accuracy === null ? "—" : `${accuracy}%`}
          </Text>
        </View>
        <View className="flex-row justify-between">
          <Text className="text-base text-muted-foreground">Duration</Text>
          <Text className="text-base font-semibold text-foreground">
            {minutes}:{seconds.toString().padStart(2, "0")}
          </Text>
        </View>
      </View>

      <View className="gap-3">
        <Button label="Play Again" onPress={onPlayAgain} />
        <Button label="Return to List" variant="outline" onPress={onReturn} />
      </View>
    </ScrollView>
  );
}
