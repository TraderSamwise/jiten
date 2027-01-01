import { describe, test, expect } from "vitest";
import { createTestDb, withStatements } from "@/test/test-db";
import { DEFAULT_NEW_PER_SESSION, resolveNewPerSession } from "@/stores/simple-srs";
import {
  buildListExport,
  importListToDb,
  listExportFilename,
  parseListImport,
  type JitenExportFile,
} from "./list-transfer";

// ─── Helpers ───

function validExport(overrides?: Partial<JitenExportFile>): JitenExportFile {
  return {
    format: "jiten-list-v1",
    exportedAt: "2025-01-15T10:00:00.000Z",
    list: {
      name: "JLPT N5 Vocab",
      description: "Basic vocabulary",
      flashcardMode: "add_order",
      frontFaces: ["kanji"],
      backFaces: ["english"],
      autoPlayAudio: false,
    },
    entries: [
      { entryId: 1000, addedAt: "2025-01-15T10:00:00.000Z" },
      { entryId: 2000, addedAt: "2025-01-15T10:01:00.000Z" },
    ],
    ...overrides,
  };
}

// ─── parseListImport ───

describe("parseListImport", () => {
  describe("valid input", () => {
    test("parses a minimal valid export", () => {
      const data = validExport();
      const result = parseListImport(JSON.stringify(data));
      expect(result.format).toBe("jiten-list-v1");
      expect(result.list.name).toBe("JLPT N5 Vocab");
      expect(result.entries).toHaveLength(2);
    });

    test("preserves all list fields", () => {
      const data = validExport({
        list: {
          name: "Verbs",
          description: null,
          flashcardMode: "srs",
          frontFaces: ["kana", "kanji"],
          backFaces: ["english"],
          autoPlayAudio: true,
        },
      });
      const result = parseListImport(JSON.stringify(data));
      expect(result.list).toEqual(data.list);
    });

    test("preserves entry data", () => {
      const data = validExport();
      const result = parseListImport(JSON.stringify(data));
      expect(result.entries[0]).toEqual({
        entryId: 1000,
        addedAt: "2025-01-15T10:00:00.000Z",
      });
    });

    test("parses export with study history", () => {
      const data = validExport({
        studyHistory: {
          studyPosition: 5,
          srsCards: [
            {
              entryId: 1000,
              due: "2025-01-20T00:00:00.000Z",
              stability: 4.5,
              difficulty: 5.0,
              elapsedDays: 3,
              scheduledDays: 5,
              reps: 3,
              lapses: 0,
              state: 2,
              lastReview: "2025-01-15T10:00:00.000Z",
              frontMode: "kanji",
              backMode: "english",
              createdAt: "2025-01-10T10:00:00.000Z",
              updatedAt: "2025-01-15T10:00:00.000Z",
              reviewLogs: [
                {
                  rating: 3,
                  state: 2,
                  due: "2025-01-20T00:00:00.000Z",
                  stability: 4.5,
                  difficulty: 5.0,
                  elapsedDays: 3,
                  scheduledDays: 5,
                  reviewedAt: "2025-01-15T10:00:00.000Z",
                },
              ],
            },
          ],
        },
      });
      const result = parseListImport(JSON.stringify(data));
      expect(result.studyHistory).toBeDefined();
      expect(result.studyHistory!.studyPosition).toBe(5);
      expect(result.studyHistory!.srsCards).toHaveLength(1);
      expect(result.studyHistory!.srsCards![0].reviewLogs).toHaveLength(1);
    });

    test("accepts export with empty entries array", () => {
      const data = validExport({ entries: [] });
      const result = parseListImport(JSON.stringify(data));
      expect(result.entries).toHaveLength(0);
    });

    test("accepts export without studyHistory", () => {
      const data = validExport();
      delete (data as any).studyHistory;
      const result = parseListImport(JSON.stringify(data));
      expect(result.studyHistory).toBeUndefined();
    });

    test("parses export with simple SRS data", () => {
      const data = validExport({
        list: {
          name: "Common2",
          description: null,
          flashcardMode: "simple_srs",
          frontFaces: ["kanji"],
          backFaces: ["english"],
          autoPlayAudio: false,
        },
        simpleSrsData: {
          studyPosition: 100,
          cards: [
            { entryId: 1000, stage: 1, n: 8951.5938, interval: 365 },
            { entryId: 2000, stage: 0, n: 8866.4814, interval: 0.3333 },
          ],
        },
      });
      const result = parseListImport(JSON.stringify(data));
      expect(result.list.flashcardMode).toBe("simple_srs");
      expect(result.simpleSrsData).toBeDefined();
      expect(result.simpleSrsData!.studyPosition).toBe(100);
      expect(result.simpleSrsData!.cards).toHaveLength(2);
      expect(result.simpleSrsData!.cards[0]).toEqual({
        entryId: 1000,
        stage: 1,
        n: 8951.5938,
        interval: 365,
      });
    });

    test("accepts simple SRS export without studyHistory", () => {
      const data = validExport({
        list: {
          name: "Test",
          description: null,
          flashcardMode: "simple_srs",
          frontFaces: ["kanji"],
          backFaces: ["english"],
          autoPlayAudio: false,
        },
        simpleSrsData: {
          studyPosition: 0,
          cards: [],
        },
      });
      const result = parseListImport(JSON.stringify(data));
      expect(result.simpleSrsData).toBeDefined();
      expect(result.simpleSrsData!.cards).toHaveLength(0);
      expect(result.studyHistory).toBeUndefined();
    });
  });

  describe("invalid input", () => {
    test("rejects invalid JSON", () => {
      expect(() => parseListImport("{not json")).toThrow(/not a list from Jiten, or it is damaged/);
    });

    test("rejects empty string", () => {
      expect(() => parseListImport("")).toThrow(/not a list from Jiten, or it is damaged/);
    });

    test("rejects wrong format identifier", () => {
      const data = validExport();
      (data as any).format = "unknown-v2";
      expect(() => parseListImport(JSON.stringify(data))).toThrow(/not a list from Jiten/);
    });

    test("rejects missing format field", () => {
      const data = validExport();
      delete (data as any).format;
      expect(() => parseListImport(JSON.stringify(data))).toThrow(/not a list from Jiten/);
    });

    test.each([
      '{"version":1,"exportedAt":"2026","tables":{"lists":[]}}',
      '\uFEFF{\n  "version": 1,\n  "tables": {',
      '{"version":2,"exportedAt":"2027","data":{"lists":{"columns":[],"rows":[]}}}',
      JSON.stringify({
        version: 1,
        tables: { books: [{ raw_content: '{"format":"jiten-list-v2"}' }] },
      }),
    ])("says where a backup belongs, whole or not: %s", (backup) => {
      expect(() => parseListImport(backup)).toThrow(/backup.*Settings/);
    });

    test("takes a list that someone has given a version", () => {
      const json = JSON.stringify({ version: 1, ...validExport() });
      expect(parseListImport(json).entries).toHaveLength(2);
    });

    test("rejects missing list object", () => {
      const data = validExport();
      delete (data as any).list;
      expect(() => parseListImport(JSON.stringify(data))).toThrow(/list is damaged/);
    });

    test("rejects list without name", () => {
      const data = validExport();
      delete (data as any).list.name;
      expect(() => parseListImport(JSON.stringify(data))).toThrow(/list is damaged/);
    });

    test("rejects missing entries array", () => {
      const data = validExport();
      delete (data as any).entries;
      expect(() => parseListImport(JSON.stringify(data))).toThrow(/list is damaged/);
    });

    test("rejects entries as non-array", () => {
      const data = validExport();
      (data as any).entries = "not an array";
      expect(() => parseListImport(JSON.stringify(data))).toThrow(/list is damaged/);
    });
  });
});

describe("progress in a file that was edited by hand", () => {
  const AT = "2026-05-01T00:00:00.000Z";
  const good = {
    entryId: 1000,
    due: AT,
    stability: 2,
    difficulty: 5,
    elapsedDays: 0,
    scheduledDays: 2,
    reps: 3,
    lapses: 0,
    state: 2,
    lastReview: AT,
    frontMode: "kanji",
    backMode: "english",
    createdAt: AT,
    updatedAt: AT,
    reviewLogs: [],
  };
  const parse = (history: unknown) =>
    parseListImport(JSON.stringify({ ...validExport(), studyHistory: history }));

  test.each([
    { due: "soon" },
    { due: null },
    { stability: null },
    { stability: "big" },
    { stability: -1 },
    { difficulty: "x" },
    { state: 9 },
    { state: 1.5 },
    { reps: -2 },
    { lastReview: "yesterday" },
    { entryId: "1000" },
  ])("leaves out a card with %j, and counts it", (wrong) => {
    const other = { ...good, entryId: 2000 };
    const data = parse({ studyPosition: 1, srsCards: [{ ...good, ...wrong }, other, null] });
    expect(data.studyHistory!.srsCards).toEqual([other]);
    expect(data.unreadableCards).toBe(2);
  });

  test.each([
    ["createdAt", [undefined, null, {}, "x"]],
    ["updatedAt", [undefined]],
    ["frontMode", [undefined, null, 5]],
    ["backMode", [undefined, null, 5]],
  ])("stores a card whose %s is missing or none", async (key, values) => {
    for (const value of values) {
      const data = parse({ studyPosition: 0, srsCards: [{ ...good, [key]: value }] });
      expect(data.unreadableCards).toBe(0);
      const db = createTestDb();
      await importListToDb(db, data, true);
      expect(await db.getAllAsync("SELECT front_mode, back_mode FROM srs_cards")).toEqual([
        { front_mode: "kanji", back_mode: "english" },
      ]);
      db.close();
    }
  });

  test("stores a date as the app writes it, or a session would not find the card", () => {
    const log = { ...good, rating: 3, reviewedAt: "2026-05-01T09:00:00+09:00" };
    const card = { ...good, due: "May 5, 2026 UTC", lastReview: "2026-05-01", reviewLogs: [log] };
    const [read] = parse({ studyPosition: 0, srsCards: [card] }).studyHistory!.srsCards!;
    expect(read.due).toBe("2026-05-05T00:00:00.000Z");
    expect(read.lastReview).toBe("2026-05-01T00:00:00.000Z");
    expect(read.reviewLogs[0].reviewedAt).toBe("2026-05-01T00:00:00.000Z");
  });

  test("takes days that a clock set back has made negative as none", () => {
    const log = { ...good, rating: 3, reviewedAt: AT, elapsedDays: -2 };
    const card = { ...good, elapsedDays: -1, reviewLogs: [log] };
    const data = parse({ studyPosition: 0, srsCards: [card] });
    expect(data.unreadableCards).toBe(0);
    expect(data.studyHistory!.srsCards![0]).toMatchObject({
      elapsedDays: 0,
      reviewLogs: [{ elapsedDays: 0 }],
    });
  });

  test("takes an empty kanji for none", () => {
    const cards = [
      { ...good, kanjiLiteral: "" },
      { ...good, entryId: null, kanjiLiteral: "" },
    ];
    const data = parse({ studyPosition: 0, srsCards: cards });
    expect(data.studyHistory!.srsCards).toEqual([good]);
    expect(data.unreadableCards).toBe(1);
  });

  test("keeps a card whose reviews cannot be read, without them", async () => {
    const log = { ...good, rating: 3, reviewedAt: AT };
    for (const [reviewLogs, kept] of [
      [5, 0],
      [undefined, 0],
      [[null, { ...log, rating: "good" }, { ...log, reviewedAt: "x" }, log], 1],
    ] as const) {
      const data = parse({ studyPosition: 0, srsCards: [{ ...good, reviewLogs }] });
      const db = createTestDb();
      await importListToDb(db, data, true);
      expect(await db.getAllAsync("SELECT id FROM srs_cards")).toHaveLength(1);
      expect(await db.getAllAsync("SELECT id FROM review_logs")).toHaveLength(kept);
      db.close();
    }
  });

  test.each([
    [-3, 0],
    [500, 2],
    ["two", 0],
    [{ a: 1 }, 0],
    [1.5, 1],
    [1, 1],
  ])("takes the place %j as %i", async (studyPosition, place) => {
    const db = createTestDb();
    await importListToDb(db, parse({ studyPosition, srsCards: [good] }), true);
    expect(await db.getAllAsync("SELECT study_position AS place FROM lists")).toEqual([{ place }]);
    db.close();
  });

  test("does the same for simple SRS", () => {
    const card = { entryId: 1000, stage: 1, n: 9000.5, interval: 2, relearning: 0, run: 0 };
    const cards = [
      card,
      { ...card, entryId: 1, stage: "x" },
      { ...card, entryId: 2, stage: 5 },
      { ...card, entryId: 3, n: null },
      { ...card, entryId: 4, interval: -4 },
      { ...card, entryId: 5, run: "three" },
    ];
    const data = parseListImport(
      JSON.stringify({ ...validExport(), simpleSrsData: { studyPosition: 0, cards } }),
    );
    expect(data.simpleSrsData!.cards).toEqual([card]);
    expect(data.unreadableCards).toBe(5);
  });

  test.each(["srsCards", "cards"])("takes %s that is no list as no progress", (what) => {
    const part = { studyPosition: 1, [what]: { a: 1 } };
    const data = parseListImport(
      JSON.stringify({
        ...validExport(),
        [what === "cards" ? "simpleSrsData" : "studyHistory"]: part,
      }),
    );
    expect(data.studyHistory?.srsCards ?? data.simpleSrsData?.cards ?? []).toEqual([]);
  });
});

describe("the new-card cap travels with a shared list", () => {
  test("exports it and imports it, so a shared list keeps its pace", async () => {
    const db = createTestDb();
    const now = "2026-05-01T00:00:00.000Z";
    await db.runAsync(
      `INSERT INTO lists (id, name, is_default, study_position, flashcard_mode,
         new_per_session, created_at, updated_at)
       VALUES ('src', 'Core 8k', 0, 0, 'simple_srs', 40, ?, ?)`,
      [now, now],
    );
    const exported = await buildListExport(db, "src", false);
    expect(exported.list.newPerSession).toBe(40);

    const listId = await importListToDb(db, exported, false);
    const row = await db.getFirstAsync<{ new_per_session: number }>(
      "SELECT new_per_session FROM lists WHERE id = ?",
      [listId],
    );
    expect(row?.new_per_session).toBe(40);
  });

  test("leaves a file that predates the column unset, rather than pinning it", async () => {
    // No `newPerSession` key at all, the way a pre-feature file looks. NULL is
    // the meaningful "unset" state: the settings input shows a placeholder, and
    // `resolveNewPerSession` turns it into the default at read time.
    const db = createTestDb();
    const listId = await importListToDb(db, validExport(), false, undefined);
    const row = await db.getFirstAsync<{ new_per_session: number | null }>(
      "SELECT new_per_session FROM lists WHERE id = ?",
      [listId],
    );
    expect(row?.new_per_session).toBeNull();
    expect(resolveNewPerSession(row?.new_per_session)).toBe(DEFAULT_NEW_PER_SESSION);
  });
});

describe("a list carried in a file", () => {
  const AT = "2026-05-01T00:00:00.000Z";

  async function addRow(db: ReturnType<typeof createTestDb>, table: string, row: object) {
    const cols = Object.keys(row);
    await db.runAsync(
      `INSERT INTO ${table} (${cols}) VALUES (${cols.map(() => "?")})`,
      Object.values(row),
    );
  }
  const card = { due: AT, difficulty: 5, elapsed_days: 0, scheduled_days: 0, lapses: 0, state: 1 };
  const dated = { created_at: AT, updated_at: AT };

  /** Everything a list is made of, apart from ids and the dates of this device. */
  async function contents(db: ReturnType<typeof createTestDb>, id: string) {
    const list = await db.getFirstAsync<Record<string, unknown>>(
      "SELECT * FROM lists WHERE id = ?",
      [id],
    );
    for (const own of ["id", "created_at", "updated_at"]) delete list![own];
    return {
      list,
      entries: await db.getAllAsync(
        "SELECT entry_id, kanji_literal, added_at FROM list_entries WHERE list_id = ? AND deleted_at IS NULL ORDER BY position, added_at, id",
        [id],
      ),
      cards: await db.getAllAsync(
        `SELECT entry_id, kanji_literal, due, stability, difficulty, reps, state, learning_steps,
           simple_stage, simple_n, simple_interval, simple_relearning, simple_run
         FROM srs_cards WHERE list_id = ? AND deleted_at IS NULL ORDER BY entry_id, kanji_literal`,
        [id],
      ),
    };
  }

  let seed = 1;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed >> 8) % n;
  };
  const NAME_PARTS = ['"', "'", ",", "\n", "\t", "=1+1", "食べる", "🍣", "\\", "%", " "];

  test("comes out as it went in, whatever the list", async () => {
    for (let round = 0; round < 60; round++) {
      const from = createTestDb();
      const mode = ["add_order", "srs", "simple_srs"][random(3)];
      await addRow(from, "lists", {
        id: "src",
        name: "L" + Array.from({ length: 5 }, () => NAME_PARTS[random(11)]).join(""),
        description: random(2) ? 'It\'s "mine",\nreally' : null,
        flashcard_mode: mode,
        front_faces: '["kana"]',
        back_faces: '["kanji","mnemonic"]',
        study_position: random(5),
        configured: 1,
        auto_play_audio: random(2),
        confusion_detection: random(2),
        voice_mode: random(2),
        typing_mode: random(2),
        mnemonic_cloze: random(2),
        disable_flip_animation: random(2),
        disable_swipe_animation: random(2),
        learning_steps: random(2) ? '["5m","1h"]' : null,
        relearning_steps: random(2) ? '["1d"]' : null,
        new_per_session: random(2) ? 1 + random(500) : null,
        ...dated,
      });
      const words = 1 + random(12);
      for (let i = 0; i < words; i++) {
        const kanji = random(3) === 0;
        const item = {
          entry_id: kanji ? 0 : 1000 + i,
          kanji_literal: kanji ? String.fromCodePoint(0x4e00 + i) : null,
          list_id: "src",
          deleted_at: random(4) === 0 ? AT : null,
        };
        await addRow(from, "list_entries", {
          id: `e${i}`,
          ...item,
          position: words - i,
          added_at: new Date(Date.parse(AT) + i * 1000).toISOString(),
        });
        await addRow(from, "srs_cards", {
          id: `c${i}`,
          ...item,
          ...card,
          ...dated,
          reps: mode === "simple_srs" ? 0 : i,
          ...(mode === "simple_srs"
            ? { due: "", difficulty: 0, stability: 0, state: 0 }
            : { stability: i, learning_steps: random(3) }),
          ...(mode === "simple_srs" && {
            simple_stage: random(2),
            simple_n: i,
            simple_interval: i / 3,
            simple_relearning: random(2),
            simple_run: random(4),
          }),
        });
      }
      await from.runAsync(
        `UPDATE lists SET study_position = MIN(study_position,
           (SELECT COUNT(*) FROM list_entries WHERE deleted_at IS NULL))`,
      );
      const to = createTestDb();
      const file = JSON.stringify(await buildListExport(from, "src", true), null, 2);
      const id = await importListToDb(to, parseListImport(file), true);
      const after = await contents(to, id);
      // Not used by simple SRS, which the import fills with the date it ran.
      if (mode === "simple_srs") for (const c of after.cards as { due: string }[]) c.due = "";
      expect(after).toEqual(await contents(from, "src"));
      from.close();
      to.close();
    }
  });

  test("a word removed from the list, or removed and added again, is not in it twice", async () => {
    const db = createTestDb();
    await addRow(db, "lists", { id: "src", name: "L", flashcard_mode: "srs", ...dated });
    for (const [id, entry_id, deleted_at] of [
      ["1", 7, AT],
      ["2", 8, AT],
      ["3", 8, null],
    ]) {
      const row = { id, entry_id, list_id: "src", deleted_at };
      await addRow(db, "list_entries", { ...row, added_at: AT });
      await addRow(db, "srs_cards", { ...row, ...card, ...dated, stability: 1, reps: 1 });
    }
    const file = await buildListExport(db, "src", true);
    expect(file.entries).toEqual([{ entryId: 8, addedAt: AT }]);
    expect(file.studyHistory!.srsCards).toHaveLength(1);
  });

  test("the place in a sequential list is that among the words left", async () => {
    const db = createTestDb();
    const list = { id: "src", name: "L", flashcard_mode: "add_order", study_position: 3 };
    await addRow(db, "lists", { ...list, ...dated });
    for (let id = 1; id <= 5; id++) {
      const deleted_at = id < 3 ? "2030-01-01T00:00:00.000Z" : null;
      const row = { id: `e${id}`, entry_id: id, list_id: "src", position: id };
      await addRow(db, "list_entries", { ...row, added_at: AT, deleted_at });
    }
    const file = await buildListExport(db, "src", true);
    expect(file.studyHistory!.studyPosition).toBe(1);
  });

  test("a file from an older build, with a removed card too, gives one card a word", () => {
    const one = { entryId: 8, kanjiLiteral: undefined, addedAt: AT };
    const schedule = { due: AT, stability: 2, difficulty: 5, elapsedDays: 0, scheduledDays: 2 };
    const studied = { ...schedule, state: 2, lapses: 0, lastReview: AT };
    const simple = { entryId: 8, stage: 0, n: 9000, interval: 0.3 };
    const file = {
      ...validExport({ entries: [one, one] }),
      studyHistory: {
        studyPosition: 0,
        srsCards: [
          { ...studied, entryId: 8, reps: 9 },
          { ...studied, entryId: 8, reps: 0 },
          null,
          { ...studied, entryId: 0, kanjiLiteral: "食", reps: 0 },
        ],
      },
      simpleSrsData: { studyPosition: 0, cards: [simple, { ...simple, stage: 1 }] },
    };
    const read = parseListImport(JSON.stringify(file));
    expect(read.studyHistory!.srsCards!.map((c) => c.reps)).toEqual([9, 0]);
    expect(read.simpleSrsData!.cards).toEqual([{ ...simple, stage: 1 }]);
  });

  test("each import of one file gets a name of its own", async () => {
    const db = createTestDb();
    for (let i = 0; i < 4; i++) await importListToDb(db, validExport(), false);
    const names = await db.getAllAsync<{ name: string }>("SELECT name FROM lists");
    expect(names.map((l) => l.name).sort()).toEqual([
      "JLPT N5 Vocab",
      "JLPT N5 Vocab (imported 2)",
      "JLPT N5 Vocab (imported 3)",
      "JLPT N5 Vocab (imported)",
    ]);
  });

  test("a file edited by hand loses no word without saying so", async () => {
    const entries = (...rows: unknown[]) =>
      parseListImport("\uFEFF" + JSON.stringify({ ...validExport(), entries: rows })).entries;
    // No date, a null kanji, and one word twice.
    expect(
      entries({ entryId: 1 }, { entryId: 2, kanjiLiteral: null, addedAt: AT }, { entryId: 1 }),
    ).toEqual([
      { entryId: 1, addedAt: expect.any(String) },
      { entryId: 2, addedAt: AT },
    ]);
    for (const bad of [null, {}, { entryId: "abc" }, { kanjiLiteral: "" }]) {
      expect(() => entries({ entryId: 1 }, bad)).toThrow("Entry 2");
    }
    expect(() => parseListImport("null")).toThrow(/not a list from Jiten/);
  });

  test("settings that are missing or unknown get their defaults", async () => {
    const db = createTestDb();
    const file = validExport({
      list: { name: "L", flashcardMode: "later", learningSteps: ["soon"] } as never,
    });
    const id = await importListToDb(db, parseListImport(JSON.stringify(file)), false);
    expect((await contents(db, id)).list).toMatchObject({
      flashcard_mode: "add_order",
      front_faces: '["kanji"]',
      confusion_detection: 1,
      learning_steps: null,
    });
    expect((await contents(db, id)).entries).toHaveLength(2);
  });

  test("a long name still makes a file name that a phone accepts", () => {
    const filename = listExportFilename("漢字".repeat(200));
    expect(Buffer.byteLength(filename)).toBeLessThanOrEqual(255);
    expect(filename).toMatch(/^漢字.*\.jiten$/);
  });
});

test("an export reads the reviews of all cards together", async () => {
  const db = createTestDb();
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
  await db.runAsync(
    "INSERT INTO lists (id, name, flashcard_mode, created_at, updated_at) VALUES ('l', 'l', 'srs', '', '')",
  );
  for (let card = 1; card <= 30; card++) {
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES (?, 'l', ?, '')",
      [`e${card}`, card],
    );
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES (?, ?, 'l', '', 0, 0, 0, 0, 0, 0, 0, '', '')`,
      [`c${card}`, card],
    );
    // The newest first, and two at the same time.
    for (const [n, minute] of [9, card % 9, card % 9].entries())
      await db.runAsync("INSERT INTO review_logs VALUES (?, ?, ?, 0, '', 0, 0, 0, 0, ?)", [
        ...[`r${card}-${n}`, `c${card}`, n + 1, at(minute)],
      ]);
  }
  let statements = 0;
  const counted = withStatements(db, (own) => ({
    getAllAsync: (sql, params) => (statements++, own.getAllAsync(sql, params)),
  }));
  const { studyHistory } = await buildListExport(counted, "l", true);
  expect(statements).toBeLessThan(10);
  expect(studyHistory!.srsCards!.map((card) => card.entryId).sort((a, b) => a - b)).toEqual(
    Array.from({ length: 30 }, (_, i) => i + 1),
  );
  for (const card of studyHistory!.srsCards!)
    expect(card.reviewLogs.map((log) => [log.rating, log.reviewedAt])).toEqual([
      [2, at(card.entryId % 9)],
      [3, at(card.entryId % 9)],
      [1, at(9)],
    ]);
  db.close();
});
