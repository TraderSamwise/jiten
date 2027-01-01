import {
  compareChars,
  confirmRomaji,
  hasFlickPending,
  isReadingCompleteFor,
  norm,
  romajiToKana,
  toHira,
  type CharStatus,
} from "./typing-utils";

/** How long a whole reading that could still go on (ほn, アダプタ) waits for more. */
export const ANSWER_PAUSE_MS = 500;

export interface TypingInputState {
  /** Raw field text — may hold unconverted romaji while an IME syllable is in flight. */
  raw: string;
  /** The reading that is shown, and followed until the input leaves it for another one. */
  target: string;
  /** Every string that counts as correct (readings plus, for dictionary entries, kanji forms). */
  acceptedReadings: string[];
  /** Caller-owned: true when the user is typing kana directly (flick/kana keyboard). */
  isKanaInput: boolean;
  /** Of other words that the question fits just as well: neither right nor wrong. */
  twinReadings?: string[];
}

export interface TypingInputEvaluation {
  /** `raw` run through the IME conversion. */
  converted: string;
  /** The accepted reading that the input follows. */
  reading: string;
  /** Per-character feedback for `reading`, with the flick-pending override applied. */
  statuses: CharStatus[];
  /** Last character is a flick intermediate (か on the way to が) — not yet wrong. */
  flickPending: boolean;
  /** Grade it correct now. */
  isCorrect: boolean;
  /** A whole reading that could still go on: correct if nothing follows for ANSWER_PAUSE_MS. */
  waiting: boolean;
  /** The part of `raw` that is a whole reading, and what was typed after it. */
  answer: { raw: string; rest: string } | null;
  /** As long as `reading`, and not the beginning of any accepted one — grade it wrong. */
  overrun: boolean;
  /**
   * What the input is of a twin: its beginning, or the whole of it. "either" is a whole one that also begins an
   * accepted reading, チョコ on the way to チョコレート. Null for what is right, or leads there alone.
   */
  twin: "begun" | "whole" | "either" | null;
}

/**
 * A flick keyboard composes が by passing through か, so the trailing character
 * reads as "wrong" for a keystroke. Show it as pending instead.
 */
export function applyFlickPendingOverride(
  statuses: CharStatus[],
  converted: string,
  flickPending: boolean,
): CharStatus[] {
  if (!flickPending || statuses.length === 0) return statuses;
  const lastIdx = [...converted].length - 1;
  if (lastIdx < 0 || lastIdx >= statuses.length || statuses[lastIdx] !== "wrong") return statuses;
  const next = [...statuses];
  next[lastIdx] = "pending";
  return next;
}

function countKana(text: string): number {
  return [...text].filter((ch) => {
    const code = ch.charCodeAt(0);
    return code >= 0x3040 && code <= 0x30ff;
  }).length;
}

const plain = (text: string) => toHira(norm(text));

/** The kana in front of a syllable that is still romaji. */
const settledKana = (converted: string) => converted.replace(/[\x21-\x7e]+$/, "");

/** The reading that agrees longest with what was typed; the first one if several do. */
export function followedReading(
  converted: string,
  readings: string[],
  isKanaInput: boolean,
): string {
  const typed = [...plain(settledKana(converted))];
  let best = readings[0] ?? "";
  let bestScore = 0;
  for (const reading of readings) {
    const chars = [...plain(reading)];
    let score = 0;
    while (score < typed.length && typed[score] === chars[score]) score++;
    if (isKanaInput && hasFlickPending(converted, reading)) score += 0.5;
    if (score > bestScore) {
      best = reading;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Grade one keystroke of kana typing. `overrun` is already exclusive of `isCorrect`,
 * so callers can branch on correct-then-overrun in either order.
 *
 * Correctness is judged only against `acceptedReadings`. A caller whose
 * `acceptedReadings` omit `target` would color an answer fully correct and then grade
 * it overrun-wrong, so `target` belongs in that set.
 */
export function evaluateTypingInput({
  raw,
  target,
  acceptedReadings,
  isKanaInput,
  twinReadings = [],
}: TypingInputState): TypingInputEvaluation {
  const isWhole = (text: string, readings = acceptedReadings) =>
    isReadingCompleteFor(confirmRomaji(text), readings) || isReadingCompleteFor(text, readings);
  const isBeginning = (kana: string) =>
    acceptedReadings.some((r) => r.length > kana.length && plain(r).startsWith(plain(kana)));
  const canGoOn = (text: string) => {
    const kana = romajiToKana(text);
    return (
      kana.endsWith("n") ||
      isBeginning(kana) ||
      (isKanaInput && acceptedReadings.some((r) => hasFlickPending(kana, r)))
    );
  };

  const whole = isWhole(raw);
  const converted = whole ? confirmRomaji(raw) : romajiToKana(raw);
  const onTheWay = isBeginning(settledKana(converted));

  // What follows a whole reading belongs to the next word, unless it leads to a longer one.
  let answer = whole ? { raw, rest: "" } : null;
  for (let end = raw.length - 1; end > 0 && !answer; end--) {
    const head = raw.slice(0, end);
    if (isWhole(head) && canGoOn(head) && converted.startsWith(confirmRomaji(head))) {
      answer = { raw: head, rest: raw.slice(end).trim() };
    }
  }

  const readings = [target, ...acceptedReadings];
  const reading = followedReading(converted, readings, isKanaInput);
  const flickPending = isKanaInput && readings.some((r) => hasFlickPending(converted, r));

  const isCorrect = whole ? !canGoOn(raw) : answer !== null && !onTheWay && !flickPending;
  const waiting = whole && !isCorrect;

  const settled = plain(settledKana(converted));
  const isTwinBegun = twinReadings.some(
    (r) =>
      (settled !== "" && plain(r).startsWith(settled)) ||
      (isKanaInput && hasFlickPending(converted, r)),
  );
  let twin: TypingInputEvaluation["twin"] = null;
  if (!isCorrect && !waiting) {
    // A last n may still lead to な or ん: from nan to なに, but not from on to おと.
    const leadsOn = converted.endsWith("n")
      ? acceptedReadings.some(
          (r) =>
            plain(r).startsWith(settled) && /^[なにぬねのん]/.test(plain(r).slice(settled.length)),
        )
      : onTheWay;
    if (isWhole(raw, twinReadings)) twin = leadsOn || flickPending ? "either" : "whole";
    else if (isTwinBegun && !onTheWay && !flickPending) twin = "begun";
  }
  const isTwin = twin === "begun" || twin === "whole";

  const compared = applyFlickPendingOverride(
    compareChars(converted, reading),
    converted,
    flickPending,
  );
  const statuses = isTwin
    ? compared.map((status) => (status === "wrong" ? "untyped" : status))
    : compared;

  // Only ASCII-free kana count — a trailing unconverted "d" in "いd" isn't progress.
  const length = [...reading].length;
  const overrun =
    !isCorrect &&
    !waiting &&
    !onTheWay &&
    !flickPending &&
    !isTwin &&
    length > 0 &&
    countKana(converted) >= length;

  return { converted, reading, statuses, flickPending, isCorrect, waiting, answer, overrun, twin };
}
