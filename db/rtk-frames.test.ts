/**
 * The path's shape, read from the real course file rather than a fixture — the
 * numbers that matter here (56 units, 461 nodes, a 142-frame lesson) are
 * properties of the shipped data, and a synthetic unit would not have them.
 */
import type * as SQLite from "expo-sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { COURSE_RTK, nodeFrameRange, splitUnitIntoNodes } from "@/lib/rtk-course";
import { existsSync } from "fs";

import { COURSE_DB_PATH, hasCourseDb } from "../test/course-file";
import { DICT_DB_PATH, hasDictDb } from "../test/dictionary-db";
import Database from "better-sqlite3";
import {
  loadDecoyPieces,
  loadGlyphOrigins,
  loadPrimitivesForFrames,
  loadSimilarForFrames,
  loadStrokesForFrames,
  nodeFrames,
  unitFrames,
  unitShapes,
} from "./rtk-frames";
import { loadFrames, type Frames } from "./course";
import { getPrimitivesForKanjiAsync, getStrokePathsAsync } from "./kanji-search";

const raw = hasDictDb ? new Database(DICT_DB_PATH, { readonly: true }) : null;
afterAll(() => raw?.close());

const dictDb = {
  getAllAsync: async <T>(sql: string, params?: unknown[]): Promise<T[]> =>
    raw!.prepare(sql).all(...(params ?? [])) as T[],
} as unknown as SQLite.SQLiteDatabase;

const STROKES_DB_PATH = DICT_DB_PATH.replace("dictionary.db", "dictionary-strokes.db");
const hasStrokesDb = existsSync(STROKES_DB_PATH);
const reader = (path: string, isThere: boolean) => {
  const own = isThere ? new Database(path, { readonly: true }) : null;
  afterAll(() => own?.close());
  return {
    getAllAsync: async <T>(sql: string, params?: unknown[]): Promise<T[]> =>
      own!.prepare(sql).all(...(params ?? [])) as T[],
    getFirstAsync: async <T>(sql: string, params?: unknown[]): Promise<T | null> =>
      (own!.prepare(sql).get(...(params ?? [])) as T) ?? null,
  } as unknown as SQLite.SQLiteDatabase;
};
const strokesDb = reader(STROKES_DB_PATH, hasStrokesDb);
const courseDb = reader(COURSE_DB_PATH, hasCourseDb);
let course: Frames;
beforeAll(async () => {
  if (hasCourseDb) course = await loadFrames(courseDb);
});

describe.skipIf(!hasCourseDb)("the components a board can offer", () => {
  it("is every component the decomposition can identify", async () => {
    const pool = await loadDecoyPieces(courseDb);
    expect(pool).toHaveLength(868);
    expect(pool.every((piece) => piece.keyword && piece.target)).toBe(true);
  });

  it("names a component the way it is most often named", async () => {
    const pool = await loadDecoyPieces(courseDb);
    // 木 is "tree" on 172 edges, but also "wood", "2 trees" and "3 trees".
    expect(pool.find((piece) => piece.target === "木")?.keyword).toBe("tree");
    expect(pool.find((piece) => piece.target === "日")?.keyword).toBe("sun");
  });

  it("offers each component once", async () => {
    const pool = await loadDecoyPieces(courseDb);
    expect(new Set(pool.map((p) => p.target)).size).toBe(pool.length);
  });

  it("gives an invented primitive its substitute glyph to draw", async () => {
    const pool = await loadDecoyPieces(courseDb);
    const invented = pool.filter((piece) => piece.target.startsWith("p"));
    expect(invented.length).toBeGreaterThan(200);
    expect(invented.every((piece) => piece.glyph === null)).toBe(true);
    expect(invented.some((piece) => !!piece.displayGlyph)).toBe(true);
  });

  it("offers no component with nothing to tap", async () => {
    const pool = await loadDecoyPieces(courseDb);
    // 280 edges carry a keyword and no identity at all; none may reach a board.
    expect(pool.every((piece) => piece.glyph !== null || piece.target.startsWith("p"))).toBe(true);
  });
});

describe.skipIf(!hasDictDb || !hasCourseDb)("the path as the course holds it", () => {
  it("has 56 units and 461 nodes", async () => {
    const units = unitShapes(course);
    expect(units).toHaveLength(56);
    expect(units.map((u) => u.unit)).toEqual(Array.from({ length: 56 }, (_, i) => i + 1));
    expect(units.reduce((n, u) => n + u.nodeCount, 0)).toBe(461);
  });

  it("gives the largest unit 29 nodes", async () => {
    const units = unitShapes(course);
    expect(units.find((u) => u.unit === 23)?.nodeCount).toBe(29);
  });

  it("opens the course on 一二三四五", async () => {
    const frames = nodeFrames(course, { course: COURSE_RTK, unit: 1, node: 0 });
    expect(frames.map((f) => f.literal).join("")).toBe("一二三四五");
    expect(frames.map((f) => f.keyword)).toEqual(["one", "two", "three", "four", "five"]);
    expect(frames.map((f) => f.index)).toEqual([1, 2, 3, 4, 5]);
  });

  it("leaves the last node of the largest unit short", async () => {
    const frames = nodeFrames(course, { course: COURSE_RTK, unit: 23, node: 28 });
    expect(frames).toHaveLength(2);
  });

  it("has nothing past the end of a unit", async () => {
    expect(nodeFrames(course, { course: COURSE_RTK, unit: 1, node: 99 })).toEqual([]);
  });

  it("loads a unit in Heisig order, every frame keyworded", async () => {
    const frames = unitFrames(course, 12);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.map((f) => f.index)).toEqual(
      [...frames.map((f) => f.index)].sort((a, b) => a - b),
    );
    expect(frames.every((f) => f.keyword.length > 0)).toBe(true);
    expect(frames.every((f) => f.lesson === 12)).toBe(true);
  });

  it("finds lookalikes that are themselves frames, most alike first", async () => {
    const similar = (await loadSimilarForFrames(dictDb, course, ["親"])).get("親")!;
    expect(similar.length).toBeGreaterThan(2);
    expect(similar.every((f) => f.keyword.length > 0)).toBe(true);
    expect(similar.every((f) => (f.lesson ?? 0) >= 1 && (f.lesson ?? 0) <= 56)).toBe(true);
    expect(similar.map((f) => f.literal)).not.toContain("親");
  });

  it("leaves exactly 7 of the 2,200 frames with no lookalike of their own", async () => {
    // The number the distractor top-up exists for. The previous version of this
    // test asserted that an array was an array, which no change could break.
    const units = unitShapes(course);
    const frames = units.flatMap(({ unit }) => unitFrames(course, unit));
    expect(frames).toHaveLength(2200);

    const literals = frames.map(({ literal }) => literal);
    const similar = await loadSimilarForFrames(dictDb, course, literals);
    const counts = [...similar.values()].map(({ length }) => length);
    expect(counts).toHaveLength(2200);
    expect(counts.filter((n) => n === 0)).toHaveLength(7);
    expect(counts.filter((n) => n < 3)).toHaveLength(43);
  });

  it("never returns a frame volume 1 does not have", async () => {
    const units = unitShapes(course);
    const frames = unitFrames(course, units[units.length - 1].unit);
    expect(frames.every((f) => f.index <= 2200)).toBe(true);
  });
});

/**
 * The batched reads. A node open used to cost about twenty round trips to
 * native SQLite — three per frame plus the unit twice — and the queries were
 * never the expensive part, the crossings were. These have to agree with the
 * per-frame reads they replaced, exactly.
 */
describe.skipIf(!hasDictDb || !hasStrokesDb || !hasCourseDb)(
  "loading a node's five frames at once",
  () => {
    const LITERALS = ["日", "月", "親", "海", "聞"];

    it("gives every frame its own decomposition", async () => {
      const batched = await loadPrimitivesForFrames(courseDb, LITERALS);
      expect([...batched.keys()].sort()).toEqual([...LITERALS].sort());
      for (const literal of LITERALS) {
        const one = await getPrimitivesForKanjiAsync(courseDb, literal);
        expect(batched.get(literal)).toEqual(one);
      }
    });

    it("gives every frame its own strokes", async () => {
      const batched = await loadStrokesForFrames(strokesDb, LITERALS);
      for (const literal of LITERALS) {
        const one = await getStrokePathsAsync(strokesDb, literal);
        expect(batched.get(literal)).toEqual(one);
      }
      expect(batched.get("親")?.length).toBeGreaterThan(0);
    });

    it("gives every frame its own lookalikes, in the same order", async () => {
      const batched = await loadSimilarForFrames(dictDb, course, LITERALS);
      for (const literal of LITERALS) {
        const one = await loadSimilarForFrames(dictDb, course, [literal]);
        expect(batched.get(literal)).toEqual(one.get(literal));
      }
    });

    it("caps the lookalikes per frame, not across the node", async () => {
      // One LIMIT over a five-frame result would cut the last frames off
      // entirely — the bug a single query invites.
      const batched = await loadSimilarForFrames(dictDb, course, LITERALS, 3);
      for (const literal of LITERALS) {
        expect(batched.get(literal)!.length).toBeLessThanOrEqual(3);
        expect(batched.get(literal)!.length).toBeGreaterThan(0);
      }
    });

    it("knows a frame it was given nothing for", async () => {
      const batched = await loadPrimitivesForFrames(courseDb, ["親", "\u{20000}"]);
      expect(batched.get("\u{20000}")).toEqual([]);
      expect(batched.get("親")!.length).toBeGreaterThan(0);
    });

    it("asks nothing for an empty node", async () => {
      expect((await loadPrimitivesForFrames(courseDb, [])).size).toBe(0);
      expect((await loadStrokesForFrames(strokesDb, [])).size).toBe(0);
      expect((await loadSimilarForFrames(dictDb, course, [])).size).toBe(0);
      expect((await loadGlyphOrigins(dictDb, [])).size).toBe(0);
    });

    it("survives a dictionary with no glyph_origin column", async () => {
      // Every shipped dictionary, until base v25. Naming a missing column in a
      // SELECT throws, and this read shares a Promise.all with the option pool,
      // so a throw here cost the node its choice questions.
      const origins = await loadGlyphOrigins(dictDb, LITERALS);
      for (const [, text] of origins) expect(text.length).toBeGreaterThan(0);
    });
  },
);

describe("the premise a frame label rests on", () => {
  it.skipIf(!hasCourseDb)("gives every lesson one unbroken run of frames", async () => {
    // `nodeFrameRange` works out a node's frames as firstFrame + node * 5. That
    // is only true where a lesson's frames are consecutive, so the claim is
    // measured against the shipped data rather than assumed.
    const shapes = unitShapes(course);
    expect(shapes).toHaveLength(56);
    for (const shape of shapes) {
      expect(shape.lastFrame - shape.firstFrame + 1).toBe(shape.frames);
    }
  });

  it.skipIf(!hasCourseDb)("runs the lessons end to end with no gap between them", async () => {
    const shapes = unitShapes(course);
    expect(shapes[0].firstFrame).toBe(1);
    for (let i = 1; i < shapes.length; i++) {
      expect(shapes[i].firstFrame).toBe(shapes[i - 1].lastFrame + 1);
    }
    expect(shapes[shapes.length - 1].lastFrame).toBe(2200);
  });

  it.skipIf(!hasCourseDb)("labels a node with the frames that node actually holds", async () => {
    // The label and the content, compared against each other for real units.
    const shapes = unitShapes(course);
    // All 56, not a sample: this is the only check that would notice a label
    // drifting from the frames behind it.
    for (const shape of shapes) {
      const unit = shape.unit;
      const nodes = splitUnitIntoNodes(unitFrames(course, unit));
      for (const [node, held] of nodes.entries()) {
        const range = nodeFrameRange(shape, node)!;
        expect(range.from).toBe(held[0].index);
        expect(range.to).toBe(held[held.length - 1].index);
      }
    }
  });
});
