import type { SrsCardRow } from "@/db/types";
import { SIMPLE_SRS_REQUIRED_CORRECT } from "@/stores/simple-srs";
import { DEFAULT_LEARNING_STEPS, DEFAULT_RELEARNING_STEPS } from "@/stores/srs";

/** "chosen" are those of Smart Review and Marked for Review, which the learner knows already. */
type Kind = "due" | "new" | "chosen";

/** The cards a session counts, by id, and how many right answers each needs. */
export type SessionCards = Map<string, { kind: Kind; atStart: number; left: number }>;

interface StepSettings {
  learningSteps?: string[] | null;
  relearningSteps?: string[] | null;
}

type Schedule = Pick<SrsCardRow, "state" | "learningSteps" | "simpleStage" | "simpleRun">;

/** How many right answers in a row finish a card for today. */
export function stepsLeft(
  card: Schedule,
  mode: "srs" | "simple_srs",
  { learningSteps, relearningSteps }: StepSettings = {},
): number {
  if (mode === "simple_srs")
    return card.simpleStage === 1 ? 1 : SIMPLE_SRS_REQUIRED_CORRECT - (card.simpleRun ?? 0);
  if (card.state === 2) return 1;
  const steps =
    card.state === 3
      ? (relearningSteps ?? DEFAULT_RELEARNING_STEPS)
      : (learningSteps ?? DEFAULT_LEARNING_STEPS);
  return Math.max(1, steps.length - (card.learningSteps ?? 0));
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
