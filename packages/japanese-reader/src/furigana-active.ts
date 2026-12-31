import type { FuriganaMatchLevel, ReaderFuriganaRule } from "./furigana-types";

/**
 * Whether the page will carry ruby at all.
 *
 * This decides the line height, the `furigana-active` class and how many
 * characters fit on a page, so a single pinned reading has to count: a page
 * laid out as if it had no ruby clips the one it does have.
 */
export function hasFuriganaActive(
  sourceDefault: boolean,
  showNames: boolean,
  showCounters: boolean,
  ruleLevels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>,
  bookHasSource: boolean,
  hasPins = false,
): boolean {
  if (hasPins) return true;
  if (bookHasSource && sourceDefault) return true;
  if (showNames || showCounters) return true;
  return Object.values(ruleLevels).some((levels) => Object.values(levels).some(Boolean));
}

export function hasInjectedFuriganaActive(
  showNames: boolean,
  showCounters: boolean,
  ruleLevels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>,
  hasPins = false,
): boolean {
  if (hasPins) return true;
  if (showNames || showCounters) return true;
  return Object.values(ruleLevels).some((levels) => Object.values(levels).some(Boolean));
}
