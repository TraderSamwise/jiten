import { SCORING, type GameState, type MatchType, type MatchResult } from "./types";

export function getComboMultiplier(combo: number): number {
  const idx = Math.min(combo, SCORING.MAX_COMBO);
  return SCORING.COMBO_MULTIPLIERS[idx];
}

export function computeMatchScore(
  type: MatchType,
  combo: number,
  spawnedAt: number,
  now: number,
): MatchResult & { newCombo: number } {
  const basePoints = type === "triple" ? SCORING.TRIPLE_POINTS : SCORING.PAIR_POINTS;
  const elapsed = now - spawnedAt;
  const speedBonus = elapsed <= SCORING.SPEED_BONUS_THRESHOLD ? SCORING.SPEED_BONUS : 0;
  const newCombo = combo + 1;
  const comboMultiplier = getComboMultiplier(combo);
  const totalPoints = Math.round((basePoints + speedBonus) * comboMultiplier);

  return {
    type,
    entryId: 0, // filled by caller
    bubbleIds: [], // filled by caller
    basePoints,
    speedBonus,
    comboMultiplier,
    totalPoints,
    newCombo,
  };
}

/** In percent, of the swipes over two or more bubbles. Null without any. */
export function accuracyOf({
  matchesMade,
  invalidSwipes,
}: Pick<GameState, "matchesMade" | "invalidSwipes">): number | null {
  const swipes = matchesMade + invalidSwipes;
  return swipes > 0 ? Math.round((matchesMade / swipes) * 100) : null;
}
