import type { Bubble, MatchResult, MatchType } from "./types";
import { computeMatchScore } from "./scoring";

/**
 * Given a set of collected bubbles from a swipe, determine if they form a valid match.
 * A valid match is 2 or 3 bubbles from the same entry. Single bubbles of other entries
 * may be touched on the way, but not enough of one to match it as well: a swipe
 * through everything would always be right.
 */
export function evaluateSwipe(
  collected: Bubble[],
  combo: number,
  now: number,
): { match: (MatchResult & { newCombo: number }) | null; isInvalid: boolean } {
  if (collected.length < 2) {
    return { match: null, isInvalid: false };
  }

  // Group by entryId
  const byEntry = new Map<number, Bubble[]>();
  for (const b of collected) {
    const arr = byEntry.get(b.entryId) ?? [];
    arr.push(b);
    byEntry.set(b.entryId, arr);
  }

  const groups = [...byEntry.values()].filter((group) => group.length >= 2);
  if (groups.length !== 1) {
    return { match: null, isInvalid: true };
  }
  const [group] = groups;

  // Check for duplicate kinds (can't match two kanji from same entry)
  const kinds = new Set(group.map((b) => b.kind));
  if (kinds.size < group.length) {
    return { match: null, isInvalid: true };
  }

  const type: MatchType = group.length >= 3 ? "triple" : "pair";
  const earliestSpawn = Math.min(...group.map((b) => b.spawnedAt));
  const result = computeMatchScore(type, combo, earliestSpawn, now);
  result.entryId = group[0].entryId;
  result.bubbleIds = group.map((b) => b.id);

  return { match: result, isInvalid: false };
}
