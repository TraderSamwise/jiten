import { useEffect, useReducer } from "react";
import { AppState } from "react-native";
import { getLogicalToday } from "@/lib/day-boundary";
import { getEndOfLogicalDay } from "@/stores/simple-srs";

/** A timer for the end of the day alone can be late: some stand still while a computer sleeps. */
const LOOK_AGAIN_MS = 60_000;

/**
 * A number that changes when the app comes back to the front and when a study day begins. What
 * a page counted for today may be out of date by then, so it counts again for each new number.
 */
export function useRecount(resetHour: number): number {
  const [count, recount] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") recount();
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    let day = getLogicalToday(resetHour);
    let timer: ReturnType<typeof setTimeout>;
    const waitForNextDay = () => {
      const left = getEndOfLogicalDay(resetHour).getTime() - Date.now();
      timer = setTimeout(look, Math.min(left, LOOK_AGAIN_MS));
    };
    const look = () => {
      const today = getLogicalToday(resetHour);
      if (today !== day) recount();
      day = today;
      waitForNextDay();
    };
    waitForNextDay();
    return () => clearTimeout(timer);
  }, [resetHour]);

  return count;
}
