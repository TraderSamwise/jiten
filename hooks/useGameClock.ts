import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { startGameClock, type GameClock } from "@/lib/game-clock";

/** The clock of a game, or that of a saved one, which stops while nobody can see the page. */
export function useGameClock(saved?: GameClock): GameClock {
  const [clock] = useState(() => saved ?? startGameClock());
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") clock.comeBack("app");
      else clock.leave("app");
    });
    return () => subscription.remove();
  }, [clock]);
  useFocusEffect(
    useCallback(() => {
      clock.comeBack("page");
      return () => clock.leave("page");
    }, [clock]),
  );
  return clock;
}
