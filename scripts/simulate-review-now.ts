/**
 * What one press of "Review Now" should bring, `yarn simulate:review-now`, for
 * docs/simple-srs-decisions.md.
 *
 * Ten new words a day for 90 days and all that is due, with the app's own `reviewCard()` and 8
 * seconds for an answer. Nine of ten answers in a step are right, and a review as often as FSRS
 * expects. When nothing else is left, a learner waits for the next card or presses "Review Now".
 *
 * FSRS gives a step that is answered early as much as one answered in time, so its own figures
 * cannot show harm. "known*" assumes some: a right answer leaves a word up to half as strong, by
 * the share of the step that was not waited for.
 */
import type { Card } from "ts-fsrs";
import { getEndOfLogicalDay } from "../stores/simple-srs";
import { createNewCard, getFsrsInstance, Rating, reviewCard } from "../stores/srs";

process.env.TZ = "Europe/Berlin";
const RESET_HOUR = 3;
const MINUTE = 60_000;
const ANSWER_MS = 8_000;
const DAYS = 90;
const NEW_A_DAY = 10;
const SEEDS = [1, 2, 3, 4];
/** What a press takes along: the cards due so long after the first one. */
const RULES = { one: 0, "20 minutes": 20 * MINUTE, all: Infinity };
/** How long a learner waits before pressing. */
const LEARNERS = { "never presses": Infinity, "waits a minute": MINUTE, "always presses": 0 };

/** `counted` is the scheduler's card, `real` the same with what is truly remembered. */
type Word = { counted: Card; real: Card; shownAt: number };

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

function randomFrom(seed: number) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

function study(
  steps: string[],
  ahead: number,
  patience: number,
  isEarlyWorse: boolean,
  seed: number,
) {
  const fsrs = getFsrsInstance(steps);
  const luck = randomFrom(4242 * seed + 1);
  luck();
  const recall = ({ real }: Word, at: number) =>
    fsrs.get_retrievability({ ...real, state: 2 }, new Date(at), false);
  const byDue = (a: Word, b: Word) => +a.counted.due - +b.counted.due;
  const words: Word[] = [];
  const days: { screens: number; answers: number; minutes: number }[] = [];

  for (let day = 0; day < DAYS; day++) {
    const start = +new Date(2026, 0, 5 + day, 20);
    const end = +getEndOfLogicalDay(RESET_HOUR, new Date(start));
    const queue = words.filter(({ counted }) => +counted.due < end).sort(byDue);
    for (let i = 0; i < NEW_A_DAY; i++) {
      const word = { counted: createNewCard(), real: createNewCard(), shownAt: 0 };
      words.push(word);
      queue.push(word);
    }
    let now = start;
    let screens = 0;
    let answers = 0;
    let waiting: Word[] = [];
    /** Those due by then, out of the ones that wait. */
    const take = (until: number) => {
      const taken = waiting.filter(({ counted }) => +counted.due <= until).sort(byDue);
      waiting = waiting.filter((word) => !taken.includes(word));
      return taken;
    };
    while (queue.length + waiting.length > 0) {
      // Behind the card in view.
      for (const word of take(now)) queue.splice(1, 0, word);
      if (queue.length === 0) {
        screens++;
        const first = Math.min(...waiting.map(({ counted }) => +counted.due));
        if (first - now <= patience) now = first;
        queue.push(...take(now === first ? first : first + ahead));
      }
      const word = queue.shift()!;
      const { counted, shownAt } = word;
      const isStep = counted.state === 1 || counted.state === 3;
      const waited = isStep ? Math.min(1, (now - shownAt) / (+counted.due - shownAt)) : 1;
      const isRight = luck() < (counted.state === 2 ? recall(word, now) : 0.9);
      now += ANSWER_MS;
      answers++;
      const answer = (card: Card) =>
        reviewCard(card, isRight ? Rating.Good : Rating.Again, RESET_HOUR, new Date(now), fsrs);
      const { stability, difficulty } = word.real;
      word.real = answer({ ...counted, stability, difficulty });
      if (isEarlyWorse && isRight) word.real.stability *= 1 - 0.5 * (1 - waited);
      word.counted = answer(counted);
      word.shownAt = now;
      if (word.counted.state !== 2 && +word.counted.due < end) waiting.push(word);
    }
    days.push({ screens, answers, minutes: (now - start) / MINUTE });
  }
  const last = +new Date(2026, 0, 5 + DAYS, 20);
  return { days, known: 100 * mean(words.map((word) => recall(word, last))) };
}

console.log(
  "| steps | learner | a press brings | waiting screens on day 1 | a day | answers a day | minutes a day | known | known* |",
);
console.log(`|${" --- |".repeat(9)}`);
for (const steps of [
  ["1m", "10m"],
  ["1m", "10m", "3h"],
])
  for (const [learner, patience] of Object.entries(LEARNERS))
    for (const [rule, ahead] of Object.entries(RULES)) {
      if (patience === Infinity && ahead > 0) continue;
      const runs = SEEDS.map((seed) => study(steps, ahead, patience, false, seed));
      const worse = SEEDS.map((seed) => study(steps, ahead, patience, true, seed));
      // Without the first week, in which there is little to review.
      const aDay = (what: "screens" | "answers" | "minutes") =>
        mean(runs.flatMap(({ days }) => days.slice(7).map((day) => day[what])));
      const figures = [
        mean(runs.map(({ days }) => days[0].screens)),
        aDay("screens"),
        aDay("answers"),
        aDay("minutes"),
        mean(runs.map(({ known }) => known)),
        mean(worse.map(({ known }) => known)),
      ].map((figure) => figure.toFixed(1));
      console.log(
        `| ${[steps.join(" "), learner, patience === Infinity ? "-" : rule, ...figures].join(" | ")} |`,
      );
    }
