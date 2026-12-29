/**
 * What FSRS makes of the days between reviews, `yarn simulate:fsrs days`, and how many reviews
 * come of the new words a day, `yarn simulate:fsrs load`, for docs/simple-srs-decisions.md.
 *
 * days: 300 cards, one of ten answers wrong, over a year with both changes of the clocks. Each day
 * is studied at the hour given, up to 90 minutes sooner or later. "ts-fsrs" gives the library
 * the times as they are, as the app did until JTN-166; "app" is the app's own `reviewCard()`.
 *
 * load: a list without end, studied to the last card each evening for a year, with the app's own
 * scheduler and default steps. A card is right as often as said, whatever its age.
 */
import type { Card } from "ts-fsrs";
import { countDays } from "../lib/day-boundary";
import { endOfLogicalDayISO } from "../stores/simple-srs";
import { createNewCard, getFsrsInstance, Rating, reviewCard } from "../stores/srs";

const RESET_HOUR = 3;
const CARDS = 300;
const DAYS = 365;
const SPREAD_HOURS = 1.5;
const CASES: [zone: string, hour: number][] = [
  ["Asia/Tokyo", 9],
  ["Asia/Tokyo", 21],
  ["America/Los_Angeles", 17],
  ["America/New_York", 20],
  ["Europe/Berlin", 20],
];

const fsrs = getFsrsInstance();
const schedulers: Record<string, typeof reviewCard> = {
  "ts-fsrs": (card, rating, _resetHour, now = new Date()) => fsrs.repeat(card, now)[rating].card,
  app: reviewCard,
};

function randomFrom(seed: number) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

function simulate(review: typeof reviewCard, hour: number) {
  const random = randomFrom(4242);
  const starts = Array.from({ length: DAYS }, (_, day) => {
    const minutes = Math.round((hour + (random() - 0.5) * 2 * SPREAD_HOURS) * 60);
    return new Date(2026, 0, 5 + day, 0, minutes);
  });
  const sum = { reviews: 0, wrong: 0, sameDay: 0, answers: 0 };
  for (let i = 0; i < CARDS; i++) {
    const luck = randomFrom(1000 + i * 31);
    luck();
    let card = createNewCard();
    for (let day = i % 30; day < DAYS; day++) {
      let now = starts[day];
      const isDue = () => {
        if (card.state === 0) return true;
        if (card.state !== 2) return card.due <= now;
        return card.due.toISOString() <= endOfLogicalDayISO(RESET_HOUR, now);
      };
      while (isDue()) {
        const before = card;
        card = review(card, luck() < 0.9 ? Rating.Good : Rating.Again, RESET_HOUR, now);
        sum.answers++;
        if (before.state === 2) {
          const days = countDays(before.last_review!, now, RESET_HOUR);
          sum.reviews++;
          if (card.elapsed_days !== days) sum.wrong++;
          if (card.elapsed_days === 0 && days > 0) sum.sameDay++;
        }
        if (card.state === 2) break;
        now = new Date(now.getTime() + 11 * 60_000);
      }
    }
  }
  return sum;
}

function compareDays() {
  for (const [zone, hour] of CASES) {
    process.env.TZ = zone;
    for (const [name, review] of Object.entries(schedulers)) {
      const { reviews, wrong, sameDay, answers } = simulate(review, hour);
      const share = Math.round((100 * wrong) / reviews);
      console.log(
        `${zone} ${hour}:00, ${name}: ${reviews} reviews, ${wrong} (${share}%) with a wrong count of days, ${sameDay} taken for the same day; ${answers} answers in all`,
      );
    }
  }
}

/** For each day of a year: the cards that were due, and all answers with the steps of the day. */
function studyForAYear(newWordsADay: number, right: number) {
  const luck = randomFrom(4242);
  luck();
  const due = Array.from({ length: DAYS }, (): Card[] => []);
  return due.map((cards, day) => {
    const evening = new Date(2026, 0, 5 + day, 20);
    let answers = 0;
    for (let card of [...cards, ...Array.from({ length: newWordsADay }, createNewCard)]) {
      let now = evening;
      do {
        card = reviewCard(card, luck() < right ? Rating.Good : Rating.Again, RESET_HOUR, now);
        answers++;
        now = card.due;
      } while (card.state !== 2);
      due[day + countDays(evening, card.due, RESET_HOUR)]?.push(card);
    }
    return { reviews: cards.length, answers };
  });
}

function compareLoads() {
  console.log(
    "| new words a day | right | reviews a day by d30 | d90 | d365 | answers a day by d365 |",
  );
  console.log("| --- | --- | --- | --- | --- | --- |");
  for (const right of [0.9, 0.8])
    for (const newWords of [5, 10, 20, 50]) {
      const days = studyForAYear(newWords, right);
      // Of the week up to that day, as single days go up and down.
      const mean = (what: "reviews" | "answers", day: number) =>
        Math.round(days.slice(day - 7, day).reduce((sum, d) => sum + d[what], 0) / 7);
      const reviews = [30, 90, 365].map((day) => mean("reviews", day));
      console.log(
        `| ${[newWords, `${right * 100}%`, ...reviews, mean("answers", 365)].join(" | ")} |`,
      );
    }
}

const only = process.argv[2];
if (only !== "load") compareDays();
if (only !== "days") compareLoads();
