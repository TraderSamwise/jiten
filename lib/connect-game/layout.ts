import type { Bubble, BubbleKind } from "./types";

const BUBBLE_HEIGHT = 44;
const BUBBLE_PADDING = 24; // horizontal text padding
const MIN_CHAR_WIDTH = 14;
const MAX_CHAR_WIDTH = 10;

/** What a finger may be beside a bubble and still touch it (pixels). */
export const TOUCH_MARGIN = 8;
/** So that no point of the field touches two. */
const GAP = 2 * TOUCH_MARGIN;
/** Attempts at a random place for a bubble, and at a whole wave. */
const PLACE_ATTEMPTS = 30;
const WAVE_ATTEMPTS = 8;
/** Between the places looked at once random ones were all taken (pixels). */
const GRID = 8;
/** Margin from field edges (normalized) */
const EDGE_MARGIN = 0.05;

/** Estimate bubble width from text content */
export function estimateBubbleWidth(text: string, kind: BubbleKind): number {
  const charWidth = kind === "meaning" ? MAX_CHAR_WIDTH : MIN_CHAR_WIDTH;
  return Math.max(60, text.length * charWidth + BUBBLE_PADDING);
}

export function getBubbleHeight(): number {
  return BUBBLE_HEIGHT;
}

type Box = Pick<Bubble, "x" | "y" | "width" | "height">;
type Size = Pick<Bubble, "width" | "height">;

/** Whether a finger could touch both at one point. */
export function areTooClose(a: Box, b: Box, fieldWidth: number, fieldHeight: number): boolean {
  return (
    Math.abs(a.x - b.x) * fieldWidth < (a.width + b.width) / 2 + GAP &&
    Math.abs(a.y - b.y) * fieldHeight < (a.height + b.height) / 2 + GAP
  );
}

/** A random place apart from all of these, or null if there is none. */
function findPlace(taken: Box[], size: Size, fieldWidth: number, fieldHeight: number): Box | null {
  const halfW = (size.width / fieldWidth) * 0.5;
  const halfH = (size.height / fieldHeight) * 0.5;
  const minX = EDGE_MARGIN + halfW;
  const maxX = 1 - EDGE_MARGIN - halfW;
  const minY = EDGE_MARGIN + halfH;
  const maxY = 0.7 - halfH;
  const isFree = (place: Box) =>
    !taken.some((other) => areTooClose(place, other, fieldWidth, fieldHeight));

  for (let attempt = 0; attempt < PLACE_ATTEMPTS; attempt++) {
    const x = minX + Math.random() * (maxX - minX);
    const y = minY + Math.random() * (maxY - minY);
    if (isFree({ ...size, x, y })) return { ...size, x, y };
  }
  const free: Box[] = [];
  for (let x = minX; x <= maxX; x += GRID / fieldWidth)
    for (let y = minY; y <= maxY; y += GRID / fieldHeight)
      if (isFree({ ...size, x, y })) free.push({ ...size, x, y });
  return free.length > 0 ? free[Math.floor(Math.random() * free.length)] : null;
}

/**
 * Places for bubbles of these sizes, apart from each other, or null if no room was found. With
 * `isForced` they then lie over each other.
 */
export function findPlaces(
  sizes: Size[],
  taken: Box[],
  fieldWidth: number,
  fieldHeight: number,
  isForced = false,
): Box[] | null {
  // The widest first, as a narrow one still fits beside them.
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[b].width - sizes[a].width);
  for (let attempt = 0; attempt < WAVE_ATTEMPTS; attempt++) {
    const places: Box[] = [];
    for (const i of order) {
      const field = [...taken, ...Object.values(places)];
      const place = findPlace(field, sizes[i], fieldWidth, fieldHeight);
      if (!place) break;
      places[i] = place;
    }
    if (Object.values(places).length === sizes.length) return places;
  }
  if (!isForced) return null;
  return sizes.map((size) => findPlace([], size, fieldWidth, fieldHeight)!);
}
