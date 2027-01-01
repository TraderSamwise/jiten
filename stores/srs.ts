import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  type Card,
  type FSRS,
  type Grade,
} from "ts-fsrs";
import { countDays } from "@/lib/day-boundary";

const DAY_MS = 86_400_000;

const defaultInstance = fsrs(generatorParameters({ maximum_interval: 365 }));

const instanceCache = new Map<string, FSRS>();

export const DEFAULT_LEARNING_STEPS = ["1m", "10m"];
export const DEFAULT_RELEARNING_STEPS = ["10m"];

export function getFsrsInstance(
  learningSteps: string[] = DEFAULT_LEARNING_STEPS,
  relearningSteps: string[] = DEFAULT_RELEARNING_STEPS,
): FSRS {
  const key = `${learningSteps.join(",")}_${relearningSteps.join(",")}`;
  let instance = instanceCache.get(key);
  if (!instance) {
    instance = fsrs(
      generatorParameters({
        maximum_interval: 365,
        enable_short_term: true,
        learning_steps: learningSteps as any,
        relearning_steps: relearningSteps as any,
      }),
    );
    instanceCache.set(key, instance);
  }
  return instance;
}

export { Rating };

export function createNewCard(): Card {
  return createEmptyCard();
}

/**
 * All four answers to a card. ts-fsrs counts the days since the last review by the date in
 * Greenwich, so it gets one that lies as many days back as study days have begun since.
 * See "FSRS counts study days" in docs/simple-srs-decisions.md.
 */
function schedule(card: Card, resetHour: number, now: Date, f: FSRS) {
  const { last_review } = card;
  if (!last_review) return f.repeat(card, now);
  // None if a clock that was ahead dated it in the future: of fewer than none ts-fsrs makes NaN.
  const days = Math.max(0, countDays(last_review, now, resetHour));
  return f.repeat({ ...card, last_review: new Date(now.getTime() - days * DAY_MS) }, now);
}

/** The card as an answer leaves it. */
export function reviewCard(
  card: Card,
  rating: Grade,
  resetHour: number,
  now: Date = new Date(),
  f: FSRS = defaultInstance,
): Card {
  return schedule(card, resetHour, now, f)[rating].card;
}

export function previewIntervals(
  card: Card,
  resetHour: number,
  now: Date = new Date(),
  f: FSRS = defaultInstance,
): Record<Grade, Date> {
  const results = schedule(card, resetHour, now, f);
  return {
    [Rating.Again]: results[Rating.Again].card.due,
    [Rating.Hard]: results[Rating.Hard].card.due,
    [Rating.Good]: results[Rating.Good].card.due,
    [Rating.Easy]: results[Rating.Easy].card.due,
  };
}

export function getDueCards<T extends { due: string; state: number }>(cards: T[]): T[] {
  const now = new Date();
  return cards.filter((c) => new Date(c.due) <= now);
}
