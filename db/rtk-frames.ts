import type * as SQLite from "expo-sqlite";

import { primitivesFromRows, withoutBookNote, type PrimitiveRow } from "./kanji-search";
import type { Frames } from "./course";
import type { KanjiPrimitive, StrokePath } from "@/db/types";
import type { AssemblePiece } from "@/lib/rtk-assemble";
import {
  nodesInUnit,
  splitUnitIntoNodes,
  type CourseFrame,
  type NodeRef,
  type UnitShape,
} from "@/lib/rtk-course";

/**
 * The frames of the 56 lessons, in Heisig order. 800 of the 3,000 keyworded kanji are
 * volume 3 and have no lesson, so they are not on the path.
 */
function pathFrames(frames: Frames): CourseFrame[] {
  const path: CourseFrame[] = [];
  for (const [literal, { index, keyword, lesson }] of frames)
    if (lesson !== null) path.push({ literal, index, keyword: keyword ?? "", lesson });
  return path;
}

/** The 56 unit shapes, and which frames each asks about. */
export function unitShapes(frames: Frames): UnitShape[] {
  const units = new Map<number, CourseFrame[]>();
  for (const frame of pathFrames(frames)) {
    const unit = frame.lesson!;
    units.set(unit, [...(units.get(unit) ?? []), frame]);
  }
  return [...units]
    .sort(([a], [b]) => a - b)
    .map(([unit, own]) => ({
      unit,
      frames: own.length,
      firstFrame: own[0].index,
      lastFrame: own[own.length - 1].index,
      nodeCount: nodesInUnit(own.length),
    }));
}

export const unitFrames = (frames: Frames, unit: number): CourseFrame[] =>
  pathFrames(frames).filter(({ lesson }) => lesson === unit);

/**
 * Every component the decomposition can identify, as assemble-drill decoys.
 * 868 of them, 233 being RTK's invented primitives, whose substitute glyph
 * lives on `primitives` rather than on the edge — hence the join. A component
 * with a keyword but neither a glyph nor an id is unusable as a tile and is
 * left out; `canAssemble` refuses the frames that contain one.
 */
export async function loadDecoyPieces(courseDb: SQLite.SQLiteDatabase): Promise<AssemblePiece[]> {
  const rows = await courseDb.getAllAsync<{
    target: string;
    glyph: string | null;
    keyword: string | null;
    display_glyph: string | null;
  }>(
    // The modal keyword per component, not an arbitrary one: 木 is "tree" on 172
    // edges but also "wood", "2 trees" and "3 trees", and a bare column under
    // GROUP BY would pick whichever row SQLite happened to keep.
    `SELECT target, glyph, keyword, display_glyph FROM (
       SELECT COALESCE(kp.glyph, 'p' || kp.primitive_id) AS target,
              kp.glyph AS glyph,
              kp.keyword AS keyword,
              p.display_glyph AS display_glyph,
              COUNT(*) AS n
         FROM kanji_primitives kp
         LEFT JOIN primitives p ON p.id = kp.primitive_id
        WHERE kp.keyword IS NOT NULL
          AND (kp.glyph IS NOT NULL OR kp.primitive_id IS NOT NULL)
        GROUP BY target, kp.keyword
     )
      GROUP BY target
     HAVING n = MAX(n)
      ORDER BY target`,
  );
  return rows.map((row) => ({
    target: row.target,
    glyph: row.glyph,
    displayGlyph: row.display_glyph,
    keyword: withoutBookNote(row.keyword),
  }));
}

/** The five frames of one node, in Heisig order. Empty when the node is past the unit. */
export const nodeFrames = (frames: Frames, ref: NodeRef): CourseFrame[] =>
  splitUnitIntoNodes(unitFrames(frames, ref.unit))[ref.node] ?? [];

/**
 * Everything the runner needs about a node's five frames, in one query each
 * rather than one per frame.
 *
 * Opening a node used to cost about twenty separate reads — five
 * decompositions, five sets of strokes, five lookalike lists, five glyph
 * origins, and the unit twice — and every one of them is a round trip across
 * the bridge to native SQLite. The queries themselves were never the cost.
 */

function placeholders(count: number): string {
  return Array(count).fill("?").join(", ");
}

/** The decomposition of each frame, keyed by literal. */
export async function loadPrimitivesForFrames(
  courseDb: SQLite.SQLiteDatabase,
  literals: readonly string[],
): Promise<Map<string, KanjiPrimitive[]>> {
  if (literals.length === 0) return new Map();
  const rows = await courseDb.getAllAsync<PrimitiveRow & { literal: string }>(
    `SELECT kp.literal, kp.position, kp.glyph, kp.primitive_id, kp.keyword, kp.is_primitive,
            p.display_glyph
       FROM kanji_primitives kp
       LEFT JOIN primitives p ON p.id = kp.primitive_id
      WHERE kp.literal IN (${placeholders(literals.length)})
      ORDER BY kp.literal, kp.position`,
    [...literals],
  );
  const rowsOf = new Map<string, PrimitiveRow[]>(literals.map((l) => [l, []]));
  for (const row of rows) rowsOf.get(row.literal)?.push(row);
  return new Map([...rowsOf].map(([literal, own]) => [literal, primitivesFromRows(own)]));
}

/** Each frame's stroke paths, keyed by literal. */
export async function loadStrokesForFrames(
  strokesDb: SQLite.SQLiteDatabase,
  literals: readonly string[],
): Promise<Map<string, StrokePath[]>> {
  const byLiteral = new Map<string, StrokePath[]>(literals.map((l) => [l, []]));
  if (literals.length === 0) return byLiteral;
  const rows = await strokesDb.getAllAsync<{ literal: string; stroke_paths: string | null }>(
    `SELECT literal, stroke_paths FROM kanji_strokes
      WHERE literal IN (${placeholders(literals.length)})`,
    [...literals],
  );
  for (const row of rows) {
    if (!row.stroke_paths) continue;
    try {
      byLiteral.set(row.literal, JSON.parse(row.stroke_paths) as StrokePath[]);
    } catch {
      // A malformed blob costs this frame its stroke drill, not the node.
    }
  }
  return byLiteral;
}

/**
 * Each frame's lookalikes, most alike first, keyed by literal: the distractors of a choice
 * drill. Only path frames, because a distractor needs a keyword to show.
 */
export async function loadSimilarForFrames(
  dictDb: SQLite.SQLiteDatabase,
  frames: Frames,
  literals: readonly string[],
  perFrame = 20,
): Promise<Map<string, CourseFrame[]>> {
  const byLiteral = new Map<string, CourseFrame[]>(literals.map((l) => [l, []]));
  if (literals.length === 0) return byLiteral;
  const rows = await dictDb.getAllAsync<{ source: string; similar: string }>(
    `SELECT literal AS source, similar FROM kanji_similarity
      WHERE literal IN (${placeholders(literals.length)})
      ORDER BY literal, rank`,
    [...literals],
  );
  for (const { source, similar } of rows) {
    const list = byLiteral.get(source);
    const frame = frames.get(similar);
    if (!list || list.length >= perFrame || !frame || frame.lesson === null) continue;
    const { index, keyword, lesson } = frame;
    list.push({ literal: similar, index, keyword: keyword ?? "", lesson });
  }
  return byLiteral;
}

/**
 * Wiktionary's glyph origin for each frame, keyed by literal — absent until the
 * dictionary carries the prose (dict base v25).
 */
export async function loadGlyphOrigins(
  dictDb: SQLite.SQLiteDatabase,
  literals: readonly string[],
): Promise<Map<string, string>> {
  const byLiteral = new Map<string, string>();
  if (literals.length === 0) return byLiteral;
  try {
    const rows = await dictDb.getAllAsync<{ literal: string; glyph_origin: string | null }>(
      `SELECT literal, glyph_origin FROM kanji_characters
        WHERE literal IN (${placeholders(literals.length)})`,
      [...literals],
    );
    for (const row of rows) {
      if (row.glyph_origin) byLiteral.set(row.literal, row.glyph_origin);
    }
  } catch {
    // The column arrives with dict v25. Naming it in a SELECT throws until
    // then, and this read shares a Promise.all with the drills' option pool —
    // one missing column would have cost the node its choice questions.
  }
  return byLiteral;
}
