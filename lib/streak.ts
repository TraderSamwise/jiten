/** How long a streak is, by the clocks the learner had. See "The streak" in docs/ARCHITECTURE.md. */
import { dayNumber } from "./day-boundary";

/** A time, and the clock its study day goes by (`getDayShift()`). */
export interface ClockedTime {
  time: number;
  shift: number;
}

export interface StreakInfo {
  current: number;
  longest: number;
}

/** Whether no study day lies between two times, by the clock of one of them. */
const isNextOrSame = (earlier: ClockedTime, later: ClockedTime) =>
  [earlier.shift, later.shift].some(
    (shift) => dayNumber(later.time, shift) - dayNumber(earlier.time, shift) <= 1,
  );

/** The different days that the learner's clocks showed, which are the days of the calendar. */
const countStudied = (run: ClockedTime[]) =>
  new Set(run.map(({ time, shift }) => dayNumber(time, shift))).size;

export function measureStreak(answers: ClockedTime[], now: ClockedTime): StreakInfo {
  const sorted = [...answers].sort((a, b) => a.time - b.time);
  const runs: ClockedTime[][] = [];
  for (const [i, answer] of sorted.entries())
    if (i > 0 && isNextOrSame(sorted[i - 1], answer)) runs.at(-1)!.push(answer);
    else runs.push([answer]);

  const last = sorted.at(-1);
  return {
    current: last && isNextOrSame(last, now) ? countStudied(runs.at(-1)!) : 0,
    longest: Math.max(0, ...runs.map(countStudied)),
  };
}

/** An answer from before its clock was stored has null. */
type StoredTime = { time: number; shift: number | null };

/**
 * The same with old answers among them. Nobody noted their clock, so each that the learner is
 * known to have had is tried for all of them, the device's (`clockHere`) and those stored since,
 * and the longest streak holds. One on a day that has answers with a clock is of that day.
 */
export function measureStreakWithOld(
  answers: StoredTime[],
  now: ClockedTime,
  clockHere: (time: number) => number,
): StreakInfo {
  const clocked = answers.filter((answer): answer is ClockedTime => answer.shift != null);
  if (clocked.length === answers.length) return measureStreak(clocked, now);

  const stored = [...new Set(clocked.map(({ shift }) => shift))];
  const dayOf = (time: number, shift: number) => `${dayNumber(time, shift)} by ${shift}`;
  const days = new Set(clocked.map(({ time, shift }) => dayOf(time, shift)));
  const streaks = [clockHere, ...stored.map((shift) => () => shift)].map((guess) =>
    measureStreak(
      answers.map(({ time, shift }) => ({
        time,
        shift: shift ?? stored.find((other) => days.has(dayOf(time, other))) ?? guess(time),
      })),
      now,
    ),
  );
  return {
    current: Math.max(...streaks.map(({ current }) => current)),
    longest: Math.max(...streaks.map(({ longest }) => longest)),
  };
}
