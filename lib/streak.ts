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

/** Answers with no day missed between them. */
interface Run {
  last: ClockedTime;
  newest: number;
  /** The different dates that the learner's clocks showed, which are the days of the calendar. */
  dates: Set<number>;
}

/** The date that the learner's clock showed. */
const dateOf = ({ time, shift }: ClockedTime) => dayNumber(time, shift);

/**
 * Whether a time goes on with a run: its date follows the newest there, which after a flight west
 * need not be that of the last answer, or by the clock of either no day lies between the two.
 */
function goesOn({ last, newest }: Run, next: ClockedTime): boolean {
  return (
    dateOf(next) - newest <= 1 ||
    [last.shift, next.shift].some(
      (shift) => dayNumber(next.time, shift) - dayNumber(last.time, shift) <= 1,
    )
  );
}

export function measureStreak(answers: ClockedTime[], now: ClockedTime): StreakInfo {
  const runs: Run[] = [];
  for (const answer of [...answers].sort((a, b) => a.time - b.time)) {
    let run = runs.at(-1);
    if (!run || !goesOn(run, answer)) {
      run = { last: answer, newest: -Infinity, dates: new Set() };
      runs.push(run);
    }
    run.last = answer;
    run.newest = Math.max(run.newest, dateOf(answer));
    run.dates.add(dateOf(answer));
  }
  const latest = runs.at(-1);
  return {
    current: latest && goesOn(latest, now) ? latest.dates.size : 0,
    longest: Math.max(0, ...runs.map(({ dates }) => dates.size)),
  };
}

/** An answer from before its clock was stored has null. */
type StoredTime = { time: number; shift: number | null };

/**
 * The same with old answers among them. Nobody noted their clock, so each that the learner is
 * known to have had is tried for all of them, the device's (`clockHere`) and those `stored` since,
 * and the longest streak holds. One on a day that has answers with a clock is of that day.
 */
export function measureStreakWithOld(
  answers: StoredTime[],
  now: ClockedTime,
  clockHere: (time: number) => number,
  stored: number[],
): StreakInfo {
  const clocked = answers.filter((answer): answer is ClockedTime => answer.shift != null);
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
