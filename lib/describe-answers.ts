import { countOf } from "@/lib/describe-count";

export interface GivenAnswer {
  /** The word or kanji it was given to. */
  word: string;
  correct: boolean;
}

/** "10 cards: 47 answers, 40 right", as a card can be asked several times. */
export function describeAnswers(given: readonly GivenAnswer[]): string {
  const cards = new Set(given.map(({ word }) => word)).size;
  const right = given.filter(({ correct }) => correct).length;
  return `${countOf(cards, "card")}: ${countOf(given.length, "answer")}, ${right} right`;
}
