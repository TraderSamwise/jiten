import type { DictEntry } from "@/db/types";
import { getTargetReading } from "@/lib/typing-utils";
import { kanjiSpellingOf } from "@/lib/word-spelling";
import type { SpeedPreset } from "@/stores/settings";
import type {
  Bubble,
  BubbleKind,
  GameState,
  PauseReason,
  GameMode,
  TimedDuration,
  WaveConfig,
  MatchResult,
} from "./types";
import { SCORING, SURVIVAL_LIVES } from "./types";
import { areTooClose, estimateBubbleWidth, findPlaces, getBubbleHeight } from "./layout";

// ─── Wave configuration ───

const WAVE_TIERS: Record<SpeedPreset, [WaveConfig, WaveConfig, WaveConfig]> = {
  easy: [
    { wave: 0, groupCount: 2, lifetime: 20000, driftSpeed: 0, spawnInterval: 1200 },
    { wave: 0, groupCount: 2, lifetime: 18000, driftSpeed: 0, spawnInterval: 1000 },
    { wave: 0, groupCount: 3, lifetime: 15000, driftSpeed: 0.005, spawnInterval: 900 },
  ],
  normal: [
    { wave: 0, groupCount: 2, lifetime: 15000, driftSpeed: 0, spawnInterval: 900 },
    { wave: 0, groupCount: 3, lifetime: 12000, driftSpeed: 0.01, spawnInterval: 800 },
    { wave: 0, groupCount: 4, lifetime: 10000, driftSpeed: 0.015, spawnInterval: 700 },
  ],
  hard: [
    { wave: 0, groupCount: 3, lifetime: 12000, driftSpeed: 0.01, spawnInterval: 800 },
    { wave: 0, groupCount: 4, lifetime: 9000, driftSpeed: 0.02, spawnInterval: 600 },
    { wave: 0, groupCount: 5, lifetime: 7000, driftSpeed: 0.03, spawnInterval: 500 },
  ],
};

export function getWaveConfig(
  wave: number,
  speedPreset: SpeedPreset,
  mode?: GameMode,
  pairsOnly?: boolean,
): WaveConfig {
  const tiers = WAVE_TIERS[speedPreset];
  // Zen mode: always use tier 1 (flat difficulty)
  const tierIndex = mode === "zen" ? 0 : wave <= 2 ? 0 : wave <= 4 ? 1 : 2;
  const tier = tiers[tierIndex];
  // 30% more groups when only 2 kinds (fewer bubbles per group)
  const groupCount = pairsOnly ? Math.ceil(tier.groupCount * 1.3) : tier.groupCount;
  return { ...tier, groupCount, wave };
}

function shuffle<T>(items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}

// ─── Bubble creation ───

let nextBubbleId = 0;

interface BubbleItem {
  kind: BubbleKind;
  text: string;
}

/** What a word shows on the field, or nothing if that is too little to match. */
function bubbleItems(entry: DictEntry, enabledKinds: Set<BubbleKind>): BubbleItem[] {
  const items: BubbleItem[] = [];

  // A word in kana has none, or two bubbles would say the same.
  const kanji = kanjiSpellingOf(entry);
  if (enabledKinds.has("kanji") && kanji) items.push({ kind: "kanji", text: kanji });

  const reading = getTargetReading(entry);
  if (enabledKinds.has("reading") && reading) items.push({ kind: "reading", text: reading });

  // Meaning (first English gloss, truncated)
  if (enabledKinds.has("meaning")) {
    const firstGloss = entry.senses[0]?.glosses.find((g) => g.lang === "eng");
    if (firstGloss) {
      const text =
        firstGloss.text.length > 20 ? firstGloss.text.slice(0, 18) + ".." : firstGloss.text;
      items.push({ kind: "meaning", text });
    }
  }

  // Need at least 2 items to form a matchable group
  return items.length < 2 ? [] : items;
}

interface PlacedWord {
  entryId: number;
  items: BubbleItem[];
}

/** The bubbles of these words, each apart from all others, or null if the field has no room for several. */
function createBubbles(
  words: PlacedWord[],
  waveConfig: WaveConfig,
  { bubbles, fieldWidth, fieldHeight }: GameState,
  now: number,
): Bubble[] | null {
  const wanted = words.flatMap(({ entryId, items }) =>
    items.map((item) => ({
      ...{ ...item, entryId, height: getBubbleHeight() },
      width: estimateBubbleWidth(item.text, item.kind),
    })),
  );
  const taken = bubbles.filter(isUp);
  // One comes up on any field, or the game would stand still.
  const places = findPlaces(wanted, taken, fieldWidth, fieldHeight, words.length <= 1);
  if (!places) return null;
  return wanted.map((bubble, i) => {
    // Random drift direction
    const angle = Math.random() * Math.PI * 2;
    return {
      ...bubble,
      id: `b_${nextBubbleId++}`,
      x: places[i].x,
      y: places[i].y,
      vx: Math.cos(angle) * waveConfig.driftSpeed,
      vy: Math.sin(angle) * waveConfig.driftSpeed,
      spawnedAt: now,
      lifetime: waveConfig.lifetime,
      collected: false,
      matched: false,
      expired: false,
    };
  });
}

// ─── Game initialization ───

export function createInitialState(
  mode: GameMode,
  duration: TimedDuration,
  entries: DictEntry[],
  fieldWidth: number,
  fieldHeight: number,
  speedPreset: SpeedPreset = "normal",
  enabledKinds: Set<BubbleKind> = new Set(["kanji", "reading", "meaning"]),
): GameState {
  nextBubbleId = 0;

  const entryMap = new Map<number, DictEntry>();
  const entryIds: number[] = [];

  for (const e of entries) {
    if (bubbleItems(e, enabledKinds).length > 0) {
      entryMap.set(e.id, e);
      entryIds.push(e.id);
    }
  }

  shuffle(entryIds);

  return {
    phase: "playing",
    mode,
    timedDuration: duration,
    score: 0,
    combo: 0,
    maxCombo: 0,
    wave: 1,
    lives: mode === "survival" ? SURVIVAL_LIVES : Infinity,
    matchesMade: 0,
    pairsMade: 0,
    triplesMade: 0,
    invalidSwipes: 0,
    bubbles: [],
    entryQueue: entryIds,
    activeEntryIds: new Set(),
    startedAt: Date.now(),
    turnAt: Date.now(),
    timeRemaining: mode === "timed" ? duration * 1000 : Infinity,
    entries: entryMap,
    fieldWidth,
    fieldHeight,
    pausedFor: new Set(),
    pausedAt: 0,
    speedBonusThreshold: SCORING.SPEED_BONUS_THRESHOLD,
    speedPreset,
    enabledKinds,
  };
}

// ─── Spawning ───

/** Also one that has yet to come up. */
const isUp = (bubble: Bubble) => !bubble.matched && !bubble.expired;

/** Takes the next word that is not on the field and has no bubble that looks like one there. */
function takeFreeEntry(state: GameState, shown: Set<string>): number | null {
  const next = state.entryQueue.findIndex(
    (id) =>
      !state.activeEntryIds.has(id) &&
      !bubbleItems(state.entries.get(id)!, state.enabledKinds).some((item) => shown.has(item.text)),
  );
  return next < 0 ? null : state.entryQueue.splice(next, 1)[0];
}

/**
 * Spawn a new wave of bubbles. Returns bubbles to add: fewer than the wave asks for
 * when the field has no room for more, or none, when the list has no more words that are free.
 */
export function spawnWave(state: GameState, now: number): Bubble[] {
  const pairsOnly = state.enabledKinds.size === 2;
  const config = getWaveConfig(state.wave, state.speedPreset, state.mode, pairsOnly);
  const words: PlacedWord[] = [];
  const shown = new Set(state.bubbles.filter(isUp).map((b) => b.text));

  // 1. Pick entries and create all bubbles that have room (all at time=now, no stagger yet)
  for (let i = 0; i < config.groupCount; i++) {
    let entryId = takeFreeEntry(state, shown);
    if (entryId === null) {
      // Recycle the words already played, behind those still waiting
      const played = [...state.entries.keys()].filter(
        (id) => !state.entryQueue.includes(id) && !state.activeEntryIds.has(id),
      );
      shuffle(played);
      state.entryQueue.push(...played);
      entryId = takeFreeEntry(state, shown);
    }
    if (entryId === null) break;

    state.activeEntryIds.add(entryId);
    const items = bubbleItems(state.entries.get(entryId)!, state.enabledKinds);
    for (const item of items) shown.add(item.text);
    words.push({ entryId, items });
  }

  // A small field can have no room for all of them: the last ones wait for the next wave.
  let newBubbles = createBubbles(words, config, state, now);
  while (!newBubbles) {
    const { entryId } = words.pop()!;
    state.activeEntryIds.delete(entryId);
    state.entryQueue.unshift(entryId);
    newBubbles = createBubbles(words, config, state, now);
  }

  // 2. Shuffle all bubbles so entries are interleaved
  shuffle(newBubbles);

  // 3. Stagger spawn times: each bubble appears one at a time
  for (let i = 0; i < newBubbles.length; i++) {
    newBubbles[i].spawnedAt = now + i * config.spawnInterval;
  }

  return newBubbles;
}

/**
 * The size that the field is drawn in, which only the page knows, and which can change. If bubbles
 * are too close or cut off in it, the wave comes up anew.
 */
export function setFieldSize(state: GameState, width: number, height: number, time: number): void {
  // On the web a page under another has no size. It comes back with the one it had.
  if (width <= 0 || height <= 0) return;
  if (state.fieldWidth === width && state.fieldHeight === height) return;
  Object.assign(state, { fieldWidth: width, fieldHeight: height });
  const up = state.bubbles.filter(isUp);
  const isClose = up.some((a, i) =>
    up.slice(i + 1).some((b) => areTooClose(a, b, state.fieldWidth, state.fieldHeight)),
  );
  const isCutOff = ({ x, y, width: w, height: h }: Bubble) =>
    Math.abs(x - 0.5) * width > (width - w) / 2 || Math.abs(y - 0.5) * height > (height - h) / 2;
  if (!isClose && !up.some(isCutOff)) return;
  state.bubbles = state.bubbles.filter((bubble) => !isUp(bubble));
  state.entryQueue.unshift(...state.activeEntryIds);
  state.activeEntryIds.clear();
  state.bubbles.push(...spawnWave(state, state.pausedFor.size > 0 ? state.pausedAt : time));
}

// ─── Pausing ───

/** Reasons are kept apart, so that returning to the app does not end the player's pause. */
export function pauseGame(state: GameState, reason: PauseReason, now: number): void {
  if (state.pausedFor.size === 0) state.pausedAt = now;
  state.pausedFor.add(reason);
}

/** Lifts one reason, or all of them. The game goes on once none is left, its clocks moved past the pause. */
export function resumeGame(state: GameState, now: number, reason?: PauseReason): boolean {
  if (state.pausedFor.size === 0) return false;
  if (reason) state.pausedFor.delete(reason);
  else state.pausedFor.clear();
  if (state.pausedFor.size > 0) return false;
  const pauseDuration = now - state.pausedAt;
  state.startedAt += pauseDuration;
  state.turnAt += pauseDuration;
  for (const bubble of state.bubbles) {
    if (!bubble.matched && !bubble.expired) bubble.spawnedAt += pauseDuration;
  }
  return true;
}

// ─── Tick (per-frame update) ───

export interface TickResult {
  expired: Bubble[];
  /** The words that ran out, by entry id. */
  missed: number[];
  needsNewWave: boolean;
  gameOver: boolean;
}

export function tick(state: GameState, now: number, deltaMs: number): TickResult {
  if (state.pausedFor.size > 0)
    return { expired: [], missed: [], needsNewWave: false, gameOver: false };

  const deltaSec = deltaMs / 1000;
  const expired: Bubble[] = [];
  const missed: number[] = [];

  // Update timed mode countdown
  if (state.mode === "timed") {
    state.timeRemaining = Math.max(0, state.timedDuration * 1000 - (now - state.startedAt));
    if (state.timeRemaining <= 0) {
      return { expired: [], missed: [], needsNewWave: false, gameOver: true };
    }
  }

  // Update bubble positions and check expiry
  for (const bubble of state.bubbles) {
    if (bubble.matched || bubble.expired) continue;

    // Don't update bubbles that haven't spawned yet
    if (now < bubble.spawnedAt) continue;

    // Drift
    if (bubble.vx !== 0 || bubble.vy !== 0) {
      const from = { x: bubble.x, y: bubble.y };
      bubble.x += bubble.vx * deltaSec;
      bubble.y += bubble.vy * deltaSec;

      // Bounce off edges
      const halfW = (bubble.width / state.fieldWidth) * 0.5;
      const halfH = (bubble.height / state.fieldHeight) * 0.5;
      if (bubble.x - halfW < 0.02) {
        bubble.x = 0.02 + halfW;
        bubble.vx = Math.abs(bubble.vx);
      } else if (bubble.x + halfW > 0.98) {
        bubble.x = 0.98 - halfW;
        bubble.vx = -Math.abs(bubble.vx);
      }
      if (bubble.y - halfH < 0.02) {
        bubble.y = 0.02 + halfH;
        bubble.vy = Math.abs(bubble.vy);
      } else if (bubble.y + halfH > 0.98) {
        bubble.y = 0.98 - halfH;
        bubble.vy = -Math.abs(bubble.vy);
      }

      // Turn back from another bubble, or a swipe over the one would touch the other
      const meets = state.bubbles.some(
        (other) =>
          other !== bubble &&
          isUp(other) &&
          areTooClose(bubble, other, state.fieldWidth, state.fieldHeight) &&
          // Those that had to come up over each other may drift apart
          !areTooClose({ ...bubble, ...from }, other, state.fieldWidth, state.fieldHeight),
      );
      if (meets) {
        Object.assign(bubble, from);
        bubble.vx = -bubble.vx;
        bubble.vy = -bubble.vy;
      }
    }

    // Check lifetime
    const age = now - bubble.spawnedAt;
    if (age >= bubble.lifetime) {
      bubble.expired = true;
      expired.push(bubble);
    }
  }

  // Handle expired bubbles — check if full group expired (miss)
  if (expired.length > 0) {
    const expiredEntryIds = new Set(expired.map((b) => b.entryId));
    for (const entryId of expiredEntryIds) {
      const remaining = state.bubbles.filter(
        (b) => b.entryId === entryId && !b.matched && !b.expired,
      );
      if (remaining.length === 0) {
        // Full group expired = miss
        missed.push(entryId);
        state.activeEntryIds.delete(entryId);
        if (state.mode === "zen") {
          // Zen mode: no miss penalty, no combo reset on expiry
        } else {
          if (state.mode === "survival") {
            state.lives--;
            if (state.lives <= 0) {
              return { expired, missed, needsNewWave: false, gameOver: true };
            }
          }
          state.combo = 0;
          state.score = Math.max(0, state.score + SCORING.MISS_PENALTY);
        }
      }
    }
  }

  // Check if we need a new wave
  const livingBubbles = state.bubbles.filter((b) => !b.matched && !b.expired);
  const needsNewWave = livingBubbles.length === 0;

  return { expired, missed, needsNewWave, gameOver: false };
}

// ─── Match handling ───

export function applyMatch(state: GameState, match: MatchResult & { newCombo: number }): void {
  state.score += match.totalPoints;
  state.combo = match.newCombo;
  state.maxCombo = Math.max(state.maxCombo, state.combo);
  state.matchesMade++;
  if (match.type === "triple") {
    state.triplesMade++;
  } else {
    state.pairsMade++;
  }

  // Mark matched bubbles
  for (const bubble of state.bubbles) {
    if (match.bubbleIds.includes(bubble.id)) {
      bubble.matched = true;
      bubble.collected = false;
    }
  }

  // Expire remaining bubbles from the same entry
  for (const bubble of state.bubbles) {
    if (bubble.entryId === match.entryId && !bubble.matched) {
      bubble.expired = true;
    }
  }

  state.activeEntryIds.delete(match.entryId);
}

export function handleInvalidSwipe(state: GameState): void {
  state.invalidSwipes++;
  state.combo = 0;
}

// ─── Cleanup ───

/** Remove bubbles that have been matched/expired for a while (cleanup) */
export function cleanupBubbles(state: GameState, now: number): void {
  state.bubbles = state.bubbles.filter((b) => {
    if (b.matched) return now - b.spawnedAt < b.lifetime + 1000; // keep for fade-out animation
    if (b.expired) return now - b.spawnedAt < b.lifetime + 500;
    return true;
  });
}
