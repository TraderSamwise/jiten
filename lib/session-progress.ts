import { State, type Card, type FSRS } from "ts-fsrs";
import type { SrsCardRow } from "@/db/types";
import { SIMPLE_SRS_REQUIRED_CORRECT } from "@/stores/simple-srs";
import { createNewCard, Rating, reviewCard } from "@/stores/srs";

/** "studied" are all of a list in order, and "chosen" those of Smart Review and Marked for Review, which the learner knows already. */
type Kind = "due" | "new" | "chosen" | "studied";

/** The cards a session counts, by id, and how many right answers each needs. */
export type SessionCards = Map<string, { kind: Kind; atStart: number; left: number }>;

/** How many right answers in a row finish a card of the simple mode for today. */
export const simpleStepsLeft = (card: Pick<SrsCardRow, "simpleStage" | "simpleRun">) =>
  card.simpleStage === 1 ? 1 : SIMPLE_SRS_REQUIRED_CORRECT - (card.simpleRun ?? 0);

type FsrsStep = Pick<SrsCardRow, "state" | "learningSteps">;
const fsrsSteps = new WeakMap<FSRS, Map<string, number>>();

/**
 * The same in FSRS, by asking the scheduler: after a wrong answer it passes over a step, so the
 * steps in the settings do not say it. It goes by the step alone, so each is asked about once.
 */
export function fsrsStepsLeft({ state, learningSteps }: FsrsStep, scheduler: FSRS): number {
  if (state === State.Review) return 1;
  const known = fsrsSteps.get(scheduler) ?? new Map<string, number>();
  fsrsSteps.set(scheduler, known);
  const step = `${state}/${learningSteps}`;
  const before = known.get(step);
  if (before) return before;

  const now = new Date();
  let left = 0;
  let card: Card = { ...createNewCard(), state, learning_steps: learningSteps };
  if (state !== State.New) card = { ...card, stability: 1, difficulty: 5, last_review: now };
  while (card.state !== State.Review) {
    card = reviewCard(card, Rating.Good, 0, now, scheduler);
    left++;
  }
  known.set(step, left);
  return left;
}

export function countCard(cards: SessionCards, id: string, kind: Kind, steps: number) {
  cards.set(id, { kind, atStart: steps, left: steps });
}

/**
 * What an answer, or taking one back, leaves to do. Never more than at the start: a card that
 * was due and failed needs more answers than before, and the bar would go below its beginning.
 */
export function noteStepsLeft(cards: SessionCards, id: string, left: number) {
  const card = cards.get(id);
  if (card) card.left = Math.min(left, card.atStart);
}

export interface SessionProgress {
  /** As on the Study button: only the kinds that the session has. */
  parts: { kind: Kind; done: number; all: number }[];
  isDueDone: boolean;
  percent: number;
}

/** Of a list studied in order the whole list counts, as on its own page. */
export const sumUpOrder = (done: number, all: number): SessionProgress => ({
  parts: [{ kind: "studied", done, all }],
  isDueDone: false,
  percent: all > 0 ? (done / all) * 100 : 0,
});

export function sumUpSession(cards: SessionCards): SessionProgress {
  const all = [...cards.values()];
  const parts = (["due", "new", "chosen"] as const).flatMap((kind) => {
    const ofKind = all.filter((card) => card.kind === kind);
    const done = ofKind.filter((card) => card.left === 0).length;
    return ofKind.length > 0 ? [{ kind, done, all: ofKind.length }] : [];
  });
  const sum = (key: "atStart" | "left") => all.reduce((total, card) => total + card[key], 0);
  const steps = sum("atStart");
  return {
    parts,
    isDueDone: parts.some(({ kind, done, all }) => kind !== "new" && done === all),
    percent: steps > 0 ? (1 - sum("left") / steps) * 100 : 0,
  };
}
