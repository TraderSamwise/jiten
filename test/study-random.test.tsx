// @vitest-environment jsdom

/**
 * Random study sessions on the real screen, against a plain record of what the
 * learner did: the last answer given to each showing of a card, and nothing else.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  comeBack,
  flip,
  has,
  leaveStudy,
  look,
  openBench,
  openStudy,
  press,
  settle,
  shown,
  tap,
  useStudyClock,
  wait,
  type StudyBench,
} from "./study-screen";
import { Rating, reviewCard } from "@/stores/srs";
import { nextSimpleReview } from "@/stores/simple-srs";
import type { SrsCardRow } from "@/db/types";

const SEEDS = 4;
const STEPS = 40;
const WORDS = 7;
const MINUTE = 60_000;
const RESET_HOUR = 3;

type Mode = "srs" | "simple_srs" | "add_order";
type Label = "Fail" | "Pass" | "Again" | "Hard" | "Good" | "Easy";

const RATINGS = {
  Fail: Rating.Again,
  Again: Rating.Again,
  Hard: Rating.Hard,
  Pass: Rating.Good,
  Good: Rating.Good,
  Easy: Rating.Easy,
} as const;
const isWrong = (label: Label) => RATINGS[label] === Rating.Again;

/** What an answer leaves on a card, by the app's own schedulers. */
function rated(card: SrsCardRow, label: Label, mode: Mode): SrsCardRow {
  if (mode === "add_order") return card;
  if (mode === "simple_srs") {
    return {
      ...card,
      ...nextSimpleReview(card, isWrong(label) ? "fail" : "pass").updates,
      reps: card.reps + 1,
      lapses: card.lapses + (isWrong(label) ? 1 : 0),
    };
  }
  const next = reviewCard(
    {
      due: new Date(card.due),
      stability: card.stability,
      difficulty: card.difficulty,
      elapsed_days: card.elapsedDays,
      scheduled_days: card.scheduledDays,
      reps: card.reps,
      lapses: card.lapses,
      state: card.state,
      last_review: card.lastReview ? new Date(card.lastReview) : undefined,
      learning_steps: card.learningSteps,
    },
    RATINGS[label],
    RESET_HOUR,
  );
  return {
    ...card,
    due: next.due.toISOString(),
    stability: next.stability,
    difficulty: next.difficulty,
    elapsedDays: next.elapsed_days,
    scheduledDays: next.scheduled_days,
    reps: next.reps,
    lapses: next.lapses,
    state: next.state,
    lastReview: next.last_review!.toISOString(),
    learningSteps: next.learning_steps,
  };
}

function randomFrom(seed: number) {
  let state = seed * 2654435761;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Learner {
  readonly story: string[] = [];
  private cards = new Map<number, SrsCardRow>();
  /** Answers that stand, over all sessions. */
  private answers: { word: number; label: Label; before: SrsCardRow; place: Learner["place"] }[] =
    [];
  /** How many of them the screen can still go back to. */
  private inDeck = 0;
  /** In a sequential list: the last word passed, and those to be asked again. */
  private place = { after: 0, failed: [] as number[] };

  constructor(
    private bench: StudyBench,
    private mode: Mode,
    private random: () => number,
  ) {}

  async start() {
    for (const card of await this.bench.cards()) this.cards.set(card.entryId, card);
    await openStudy();
  }

  private pick<T>(options: readonly T[]): T {
    return options[Math.floor(this.random() * options.length)];
  }

  private label(): Label {
    return has("Again")
      ? this.pick(["Again", "Hard", "Good", "Easy"] as const)
      : this.pick(["Fail", "Pass", "Pass"] as const);
  }

  private record(word: number, label: Label) {
    const before = this.cards.get(word)!;
    const { after, failed } = this.place;
    this.answers.push({ word, label, before, place: this.place });
    const others = failed.filter((other) => other !== word);
    this.place = isWrong(label)
      ? { after, failed: [...others, word] }
      : { after: Math.max(after, word), failed: others };
    this.cards.set(word, rated(before, label, this.mode));
    this.inDeck += 1;
    // A sequential list that is finished keeps no deck to go back in.
    if (this.mode === "add_order" && shown() == null) this.inDeck = 0;
  }

  private takeBack(count: number) {
    const undone = this.answers.splice(this.answers.length - count).reverse();
    for (const { word, before, place } of undone) {
      this.cards.set(word, before);
      this.place = place;
    }
    this.inDeck -= count;
  }

  private async reopen() {
    await leaveStudy();
    await openStudy();
    this.inDeck = 0;
    if (this.mode !== "add_order") return;
    const { after, failed } = this.place;
    const again = failed.filter((word) => word < after);
    const next = again.length > 0 ? Math.min(...again) : after + 1;
    expect(shown()).toBe(next > WORDS ? null : next);
  }

  async act() {
    const word = shown();
    if (word == null) {
      const next = this.pick([
        ["Review Now", "Start Over", "Continue Studying"].find((label) => has(label)) ?? "wait",
        "wait",
        "leave",
      ]);
      this.story.push(next);
      if (next === "wait") await wait(this.pick([1, 10, 600]) * MINUTE);
      else if (next === "leave") await this.reopen();
      else await press(next);
      if (next === "Continue Studying") this.inDeck = 0;
      if (next === "Start Over") {
        this.place = { after: 0, failed: [] };
        expect(shown()).toBe(1);
      }
      return;
    }

    const action = this.pick([
      "answer",
      "answer",
      "answer",
      "answer",
      "twice",
      "refused",
      "go back",
      "look back",
      "turn over",
      "wait",
      "other tab",
      "leave",
    ] as const);

    if (action === "answer" || action === "twice") {
      const label = this.label();
      this.story.push(`${action} ${word} ${label}`);
      await look();
      tap(label);
      if (action === "twice") tap(this.label());
      await settle();
      this.record(word, label);
    } else if (action === "refused") {
      const label = this.label();
      this.story.push(`refused ${word} ${label}`);
      this.bench.refuse((sql) =>
        /^(UPDATE srs_cards|INSERT OR REPLACE INTO app_flags)/.test(sql.trim()),
      );
      await press(label);
      this.bench.refuse(null);
    } else if (action === "go back" || action === "look back") {
      if (this.inDeck === 0) return;
      const steps = 1 + Math.floor(this.random() * Math.min(this.inDeck, 3));
      for (let i = 0; i < steps; i++) await press("ChevronLeft");
      const earlier = this.answers.at(-steps)!.word;
      this.story.push(`${action} ${steps} to ${earlier}`);
      expect(shown()).toBe(earlier);
      if (action === "look back") {
        await flip();
        await flip();
        for (let i = 0; i < steps; i++) await press("ChevronRight");
        expect(shown()).toBe(word);
        return;
      }
      const label = this.label();
      this.story.push(`and answer ${label}`);
      await press(label);
      this.takeBack(steps);
      this.record(earlier, label);
    } else if (action === "turn over") {
      this.story.push(action);
      await flip();
    } else if (action === "wait") {
      const minutes = this.pick([1, 10, 60 * 20]);
      this.story.push(`wait ${minutes}`);
      await wait(minutes * MINUTE);
      expect(shown()).toBe(word);
    } else if (action === "other tab") {
      this.story.push(action);
      await comeBack();
      expect(shown()).toBe(word);
    } else {
      this.story.push(action);
      await this.reopen();
    }
  }

  async check() {
    // The last two say when a row was written and when lookalikes were searched for.
    const strip = ({ updatedAt: _, lastConfusionCheck: __, ...card }: SrsCardRow) => card;
    expect((await this.bench.cards()).map(strip)).toEqual([...this.cards.values()].map(strip));

    const logs = await this.bench.db.getAllAsync(
      "SELECT card_id, rating FROM review_logs ORDER BY rowid",
    );
    const kept = this.mode === "srs" ? this.answers : [];
    expect(logs).toEqual(
      kept.map(({ word, label }) => ({ card_id: `card${word}`, rating: RATINGS[label] })),
    );

    const events = await this.bench.db.getAllAsync(
      "SELECT entry_id, correct FROM practice_events ORDER BY rowid",
    );
    expect(events).toEqual(
      this.answers.map(({ word, label }) => ({ entry_id: word, correct: isWrong(label) ? 0 : 1 })),
    );
  }
}

beforeEach(() => {
  useStudyClock("2026-03-10T10:00:00Z");
  vi.spyOn(window, "alert").mockImplementation(() => {});
  vi.spyOn(window, "confirm").mockReturnValue(true); // to take back the later answers
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const RUNS = (["srs", "simple_srs", "add_order"] as const).flatMap((mode) =>
  Array.from({ length: SEEDS }, (_, i) => [mode, i + 1] as const),
);

it.each(RUNS)(
  "stores what the learner did (%s, seed %i)",
  { timeout: 60_000 },
  async (mode, seed) => {
    const bench = await openBench({ mode, words: WORDS });
    // Only a card under review can be rated Hard or Easy.
    if (mode === "srs") {
      await bench.db.runAsync(
        `UPDATE srs_cards SET state = 2, stability = 5, difficulty = 5, reps = 3,
           scheduled_days = 5, last_review = '2026-03-05T10:00:00.000Z' WHERE entry_id % 2`,
      );
    }
    const learner = new Learner(bench, mode, randomFrom(seed));
    await learner.start();
    try {
      for (let i = 0; i < STEPS; i++) {
        await learner.act();
        await learner.check();
      }
    } catch (err) {
      throw new Error(`After: ${learner.story.join(", ")}`, { cause: err });
    }
    bench.db.close();
  },
);
