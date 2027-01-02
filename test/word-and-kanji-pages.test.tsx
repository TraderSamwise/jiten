// @vitest-environment jsdom

/** What the word, kanji, primitive and counter pages show, read from small dictionaries by the real queries. */
import React from "react";
import Database from "better-sqlite3";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  databases: {
    dictDb: null as unknown,
    course: null as { frames: Map<string, Frame>; db: unknown } | null,
    extendedDb: null as unknown,
    strokesDb: null as unknown,
    backgroundStatus: [] as { key: string; state: string }[],
    retryBackgroundDownloads: vi.fn(),
    isReady: true,
  },
}));

vi.mock("react-native", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    View: Box,
    ScrollView: Box,
    Pressable: Box,
    ActivityIndicator: () => null,
    TextInput: () => null,
    Platform: { OS: "web", select: () => undefined },
    Dimensions: { get: () => ({ width: 400, height: 800 }) },
    Linking: {},
    useWindowDimensions: () => ({ fontScale: 1 }),
    InteractionManager: {
      runAfterInteractions: (run: () => void) => {
        run();
        return { cancel() {} };
      },
    },
  };
});
vi.mock("@shopify/flash-list", () => ({
  FlashList: ({ data, renderItem, keyExtractor, ListHeaderComponent }: any) => (
    <div>
      {ListHeaderComponent}
      {data.map((item: unknown) => (
        <div key={keyExtractor(item)}>{renderItem({ item })}</div>
      ))}
    </div>
  ),
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({ push() {} }),
  useNavigation: () => navigation,
}));
const navigation = vi.hoisted(() => ({ setOptions() {} }));
vi.mock("@react-navigation/native", () => ({ useFocusEffect() {} }));
vi.mock("@/lib/navigation", () => ({ useTabRouter: () => ({}) }));
vi.mock("@/lib/icons", () => ({ Bookmark: () => null, Pencil: () => null }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({}), useIsSignedOut: () => false }));
vi.mock("@/lib/env", () => ({ env: {} }));
const askForExamples = vi.hoisted(() => vi.fn());
vi.mock("@/lib/word-examples", () => ({ requestWordExampleSentences: askForExamples }));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children, selectable }: { children?: React.ReactNode; selectable?: boolean }) => (
    <span data-selectable={selectable}>{children}</span>
  ),
}));
vi.mock("@/components/ui/card", () => {
  const Card = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { Card, PressableCard: ({ children }: any) => <article>{children}</article> };
});
vi.mock("@/components/ui/badge", () => ({ Badge: ({ label }: any) => <i>{label}</i> }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, disabled, onPress }: any) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("@/components/PitchAccent", () => ({ PitchAccent: () => null }));
vi.mock("@/components/PlayAudioButton", () => ({ PlayAudioButton: () => null }));
vi.mock("@/components/BookmarkPopover", () => ({ BookmarkPopover: () => null }));
vi.mock("@/components/PrimitiveGlyph", () => ({ PrimitiveGlyph: () => null }));
vi.mock("@/components/StrokeOrderDiagram", () => ({ StrokeOrderDiagram: () => null }));
vi.mock("@/components/MnemonicText", () => ({ MnemonicText: () => null }));
vi.mock("@/components/MnemonicEditor", () => ({ MnemonicEditor: () => null }));
vi.mock("@/components/CollapsibleSection", () => ({
  CollapsibleSection: ({ header, children }: any) => (
    <section>
      <h2>{header}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/hooks/useQuickBookmark", () => {
  const useNone = () => ({ popoverVisible: false });
  return { useQuickBookmark: useNone, useQuickBookmarkKanji: useNone };
});
vi.mock("@/hooks/useKanjiMnemonic", () => ({ useKanjiMnemonic: () => ({ loaded: true }) }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => null }));
vi.mock("@/db/sync-provider", () => ({ useSync: () => ({}) }));
const isExtendedInstalled = vi.hoisted(() => vi.fn());
vi.mock("@/db/extended-download", () => ({ hasInstalledExtendedDb: isExtendedInstalled }));
vi.mock("@/db/provider", () => ({ useDatabase: () => h.databases }));
vi.mock("@tradersamwise/jiten-reader-react-native", async (original) => ({
  ...(await original<object>()),
  decomposeWord: async () => [],
}));

import { CounterDetail } from "@/components/CounterDetail";
import { KanjiDetail } from "@/components/KanjiDetail";
import { NameDetail } from "@/components/NameDetail";
import { PrimitiveChips } from "@/components/PrimitiveChips";
import { PrimitiveDetail } from "@/components/PrimitiveDetail";
import { WordDetail } from "@/components/WordDetail";
import type { Frame } from "@/db/course";
import { getPrimitivesForKanjiAsync } from "@/db/kanji-search";

let dict: Database.Database;
let strokes: Database.Database;
let extended: Database.Database;
/** What queries wait for before they answer. */
let answer: Promise<void>;

const adapter = (db: Database.Database) => ({
  getAllAsync: async (sql: string, params: unknown[] = []) => {
    await answer;
    return db.prepare(sql).all(...params);
  },
  getFirstAsync: async (sql: string, params: unknown[] = []) => {
    await answer;
    return db.prepare(sql).get(...params) ?? null;
  },
});

/** Each spelling is its text, or its text and the tags JMdict gives it. */
function addWord(id: number, spellings: (string | [string, ...string[]])[], priority = 0) {
  dict.prepare("INSERT INTO entries (id, priority) VALUES (?, ?)").run(id, priority);
  dict.prepare("INSERT INTO kana (entry_id, text) VALUES (?, ?)").run(id, `よみ${id}`);
  dict.prepare("INSERT INTO senses (entry_id, glosses) VALUES (?, '[]')").run(id);
  for (const [text, ...tags] of spellings.map((s) => [s].flat()))
    dict
      .prepare("INSERT INTO kanji (entry_id, text, tags) VALUES (?, ?, ?)")
      .run(id, text, tags.length > 0 ? JSON.stringify(tags) : null);
}
function addKanji(literal: string, ...components: string[]) {
  dict.prepare("INSERT INTO kanji_characters (literal, stroke_count) VALUES (?, 1)").run(literal);
  for (const radical of components)
    dict.prepare("INSERT INTO kanji_radicals VALUES (?, ?)").run(literal, radical);
}
function addPrimitives(
  literal: string,
  ...parts: { id?: number; glyph?: string; keyword: string }[]
) {
  parts.forEach(({ id, glyph, keyword }, position) =>
    strokes
      .prepare("INSERT INTO kanji_primitives VALUES (?, ?, ?, ?, ?, 0)")
      .run(literal, position, glyph ?? null, id ?? null, keyword),
  );
  h.databases = { ...h.databases, course: { frames: new Map(), db: adapter(strokes) } };
}
/** What a dictionary from version 33 on has: each pair is a noun and a counter, the usual one first. */
function addNounCounters(...pairs: [entryId: number, counterId: number][]) {
  dict.exec(`CREATE TABLE noun_counters (entry_id INTEGER, counter_id INTEGER, place INTEGER)`);
  const insert = dict.prepare("INSERT INTO noun_counters VALUES (?, ?, ?)");
  pairs.forEach(([entryId, counterId], i) => insert.run(entryId, counterId, i + 1));
}
/** The chips below a heading, or null without it. */
function section(title: string) {
  const heading = [...document.querySelectorAll("h2")].find((h2) => h2.textContent === title);
  return heading ? [...heading.nextElementSibling!.children].map((c) => c.textContent) : null;
}
/** `count` characters that look like kanji, none of which is used elsewhere here. */
const someKanji = (count: number) =>
  Array.from({ length: count }, (_, i) => String.fromCodePoint(0x5000 + i));

const text = () => document.body.textContent;
const cards = () => [...document.querySelectorAll("article")].map((card) => card.textContent);
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
async function open(page: React.ReactElement) {
  const view = render(page);
  await settle();
  return view;
}

beforeEach(() => {
  dict = new Database(":memory:");
  dict.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 0, jlpt_level INTEGER, frequency INTEGER);
    CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT,
      common INTEGER NOT NULL DEFAULT 0, tags TEXT);
    CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, romaji TEXT,
      common INTEGER NOT NULL DEFAULT 0, tags TEXT);
    CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT,
      glosses TEXT, field TEXT, misc TEXT, info TEXT);
    CREATE TABLE pitch_accents (entry_id INTEGER, reading TEXT, pitch_number INTEGER);
    CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, grade INTEGER, stroke_count INTEGER,
      frequency_rank INTEGER, jlpt_level INTEGER, meanings TEXT, heisig_index INTEGER,
      nanori TEXT);
    CREATE TABLE kanji_radicals (literal TEXT, radical TEXT);
    CREATE TABLE kanji_similarity (literal TEXT, similar TEXT, score REAL, rank INTEGER);
  `);
  strokes = new Database(":memory:");
  strokes.exec(`
    CREATE TABLE primitives (id INTEGER, keyword TEXT, display_glyph TEXT, real_glyph TEXT,
      strokes INTEGER);
    CREATE TABLE kanji_primitives (literal TEXT, position INTEGER, glyph TEXT,
      primitive_id INTEGER, keyword TEXT, is_primitive INTEGER);
    INSERT INTO primitives (id, keyword) VALUES (7, 'water');
  `);
  extended = new Database(":memory:");
  extended.exec(`
    CREATE TABLE counter_readings (counter_id INTEGER, counter_kanji TEXT, counter_reading TEXT,
      counter_gloss TEXT, number TEXT, number_kanji TEXT, combined_kanji TEXT, reading TEXT);
    INSERT INTO counter_readings VALUES
      (1, '本', 'ほん', 'long things', '1', '一', '一本', 'いっぽん'),
      (2, '匹', 'ひき', 'small animals', '1', '一', '一匹', 'いっぴき');
    CREATE TABLE names (id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT, name_type TEXT,
      translation TEXT, category TEXT, name_freq INTEGER);
    INSERT INTO names (id, kanji, kana, name_type, translation, name_freq) VALUES
      (51, '東', 'あがり', 'unclass', 'Agari', NULL),
      (52, '東', 'ひがし', 'surname', 'Higashi', 90),
      (53, '東', 'あずま', 'surname', 'Azuma', 109),
      (54, '東', 'あきら', 'given', 'Akira', 1),
      (55, '日菓子', 'ひがし', 'fem', 'Higashi', 2),
      (56, '比嘉氏', 'ひがし', 'surname', 'Higashi', NULL),
      (57, '陽菓子', 'ひがし', 'fem', 'Higashi', 7),
      (60, '東, 東し', 'ひがし', 'place', 'Higashi', 3),
      (58, NULL, 'マリア', 'fem', 'Maria', NULL),
      (61, '高木', 'たかき', 'surname', 'Takaki', 25),
      (62, '高木, 髙木', 'たかぎ', 'surname', 'Takagi', 278),
      (63, '高木', 'こうき', 'given', 'Kouki', 1),
      (64, '高木, 髙木', 'たかぎ', 'place', 'Takagi', NULL),
      (65, '高木山', 'たかぎやま', 'place', 'Takagiyama', 400);
  `);
  answer = Promise.resolve();
  h.databases = {
    dictDb: adapter(dict),
    course: null,
    extendedDb: adapter(extended),
    strokesDb: null,
    backgroundStatus: [],
    retryBackgroundDownloads: vi.fn(),
    isReady: true,
  };
});
afterEach(() => {
  cleanup();
  dict.close();
  strokes.close();
  extended.close();
});

describe("a word page", () => {
  it("says that it is loading, and nothing else, until the entry is there", async () => {
    addWord(1, ["猫"]);
    let release = () => {};
    answer = new Promise((resolve) => (release = resolve));
    await open(<WordDetail entryId={1} />);
    expect(text()).toBe("Loading entry...");
    release();
    await settle();
    expect(text()).toContain("猫");
  });

  it("has each kanji of the word on its own, as the link that it is, 𠮟 and 﨑 too", async () => {
    addWord(1, ["山﨑𠮟る"]);
    await open(<WordDetail entryId={1} />);
    for (const kanji of ["山", "﨑", "𠮟"]) expect(screen.getByText(kanji).textContent).toBe(kanji);
  });

  it("says that the full dictionary will have an entry that the small one lacks", async () => {
    addWord(2, ["犬"]);
    dict.exec("UPDATE entries SET common = 1");
    const view = await open(<WordDetail entryId={1} />);
    expect(text()).toBe("This entry will be available after the full dictionary downloads.");

    addWord(1, ["猫"]);
    h.databases = { ...h.databases, dictDb: adapter(dict) };
    view.rerender(<WordDetail entryId={1} />);
    await settle();
    expect(text()).toContain("猫");
  });

  it.each([1, 0, NaN])(
    "says that there is no entry %s once the full dictionary is in",
    async (id) => {
      addWord(2, ["犬"]);
      await open(<WordDetail entryId={id} />);
      expect(text()).toBe("This entry is not in the dictionary.");
    },
  );

  it("says that an entry could not be loaded", async () => {
    dict.exec("DROP TABLE entries");
    await open(<WordDetail entryId={1} />);
    expect(text()).toBe("This entry could not be loaded.");
  });

  it("keeps a word on the screen when reading it again fails", async () => {
    addWord(1, ["猫"]);
    const view = await open(<WordDetail entryId={1} />);
    dict.exec("DROP TABLE entries");
    h.databases = { ...h.databases, dictDb: adapter(dict) };
    view.rerender(<WordDetail entryId={1} />);
    await settle();
    expect(text()).toContain("猫");

    view.rerender(<WordDetail entryId={2} />);
    await settle();
    expect(text()).toBe("This entry could not be loaded.");
  });

  it("does not show the entry before it while the next one loads", async () => {
    addWord(1, ["猫"]);
    addWord(2, ["犬"]);
    const view = await open(<WordDetail entryId={1} />);
    let release = () => {};
    answer = new Promise((resolve) => (release = resolve));
    view.rerender(<WordDetail entryId={2} />);
    await settle();
    expect(text()).toBe("Loading entry...");
    release();
    await settle();
    expect(text()).toContain("犬");
  });

  it("asks for example sentences with a word in kana as it is written", async () => {
    addWord(1, ["為る"]);
    dict.prepare("UPDATE senses SET misc = 'uk'").run();
    askForExamples.mockResolvedValue({ examples: [] });
    await open(<WordDetail entryId={1} />);
    fireEvent.click(screen.getByText("Generate"));
    await settle();
    expect(askForExamples.mock.lastCall![0].input).toMatchObject({
      word: "よみ1",
      reading: "よみ1",
    });
  });

  it("shows no example sentences that were asked for on the page of another word", async () => {
    addWord(1, ["猫"]);
    addWord(2, ["犬"]);
    const answers: ((japanese: string) => void)[] = [];
    const failures: ((err: Error) => void)[] = [];
    askForExamples.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          answers.push((japanese) => resolve({ examples: [{ japanese }] }));
          failures.push(reject);
        }),
    );
    const generate = () => fireEvent.click(screen.getByText("Generate"));
    const view = await open(<WordDetail entryId={1} />);
    generate();
    view.rerender(<WordDetail entryId={2} />);
    await settle();
    generate();

    answers[0]("猫がいる。");
    await settle();
    expect(text()).not.toContain("猫がいる。");
    expect(text()).toContain("Generating...");
    answers[1]("犬がいる。");
    await settle();
    expect(text()).toContain("犬がいる。");

    view.rerender(<WordDetail entryId={1} />);
    await settle();
    generate();
    view.rerender(<WordDetail entryId={2} />);
    await settle();
    failures[2](new Error("The AI could not answer."));
    await settle();
    expect(text()).not.toContain("The AI could not answer.");
  });
});

describe("a kanji page", () => {
  it("lists as similar only what looks so, and nothing for a sign that is no kanji", async () => {
    addKanji("未");
    addKanji("々");
    dict.exec(`INSERT INTO kanji_similarity VALUES
      ('未', '末', 0.65, 1), ('未', '米', 0.497, 2), ('未', '辛', 0.48, 3), ('々', '宛', 0.53, 1)`);
    const view = await open(<KanjiDetail literal="未" />);
    expect(text()).toContain("Similar Visually末米");
    expect(text()).not.toContain("辛");
    view.rerender(<KanjiDetail literal="々" />);
    await settle();
    expect(text()).not.toContain("Similar Visually");
  });

  it("shows the words of a kanji that the dictionary has no details on", async () => {
    addWord(1, ["国内", ["國內", "oK"]]);
    await open(<KanjiDetail literal="內" />);
    expect(text()).toContain("The dictionary has no details on this kanji.");
    expect(text()).not.toContain("Loading");
    expect(cards()).toEqual(["國內よみ1"]);
  });

  it("says that a kanji could not be loaded, and loads it at another try", async () => {
    addKanji("猫");
    dict.exec("ALTER TABLE kanji_characters RENAME TO lost");
    await open(<KanjiDetail literal="猫" />);
    expect(text()).toMatch(/Could not be loaded: [^.]*this kanji/);
    expect(text()).not.toContain("Loading");
    dict.exec("ALTER TABLE lost RENAME TO kanji_characters");
    fireEvent.click(screen.getByText("Try again"));
    await settle();
    expect(text()).not.toContain("Could not be loaded");
    expect(text()).not.toContain("Loading");
  });

  it("does not say that it has no details on a kanji that the next dictionary fails to read", async () => {
    addKanji("猫");
    const view = await open(<KanjiDetail literal="犬" />);
    expect(text()).toContain("The dictionary has no details on this kanji.");
    dict.exec("ALTER TABLE kanji_characters RENAME TO lost");
    h.databases = { ...h.databases, dictDb: adapter(dict) };
    view.rerender(<KanjiDetail literal="犬" />);
    await settle();
    expect(text()).toMatch(/Could not be loaded: [^.]*this kanji/);
    expect(text()).not.toContain("no details");
  });

  describe("parts of it that cannot be loaded", () => {
    it("are not named any more once another read of them got through", async () => {
      addKanji("猫", "田");
      addKanji("田");
      const view = await open(<KanjiDetail literal="猫" />);
      // The full dictionary fails once, for the components that the small one gave.
      const full = adapter(dict);
      const readAll = full.getAllAsync.bind(full) as (...args: unknown[]) => Promise<unknown[]>;
      let failures = 1;
      const isOfMeanings = (sql: string) => /FROM kanji_characters WHERE literal IN/.test(sql);
      full.getAllAsync = (async (sql: string, ...rest: unknown[]) => {
        if (isOfMeanings(sql) && failures-- > 0) throw new Error("disk I/O error");
        return readAll(sql, ...rest);
      }) as typeof full.getAllAsync;
      h.databases = { ...h.databases, dictDb: full };
      view.rerender(<KanjiDetail literal="猫" />);
      await settle();
      expect(failures).toBeLessThan(0);
      expect(line()).toBeUndefined();
      expect(section("Components")).toEqual(["田"]);
    });

    const strokeFile = (db: Database.Database) => {
      db.exec(`CREATE TABLE kanji_strokes (literal TEXT, stroke_paths TEXT);
        INSERT INTO kanji_strokes VALUES ('猫', '[]')`);
      return adapter(db);
    };
    const line = () => text()!.match(/Could not be loaded: [^.]*\./)?.[0];

    it("are named, and loaded at another try", async () => {
      addKanji("猫", "田");
      addKanji("田");
      addWord(1, ["猫"]);
      dict.exec("ALTER TABLE kanji_radicals RENAME TO lost; ALTER TABLE kanji RENAME TO lost_too");
      await open(<KanjiDetail literal="猫" />);
      expect(line()).toMatch(/components/);
      expect(line()).toMatch(/words/);
      expect(line()).not.toMatch(/similar|stroke/);
      dict.exec("ALTER TABLE lost RENAME TO kanji_radicals; ALTER TABLE lost_too RENAME TO kanji");
      fireEvent.click(screen.getByText("Try again"));
      await settle();
      expect(line()).toBeUndefined();
      expect(section("Components")).toEqual(["田"]);
      expect(cards()).toEqual(["猫よみ1"]);
    });

    it("are still named if they are of another file than the one that is opened anew", async () => {
      addKanji("猫");
      h.databases = { ...h.databases, strokesDb: adapter(strokes) };
      const view = await open(<KanjiDetail literal="猫" />);
      expect(line()).toBe("Could not be loaded: stroke order.");
      // The full dictionary in the place of the small one.
      h.databases = { ...h.databases, dictDb: adapter(dict) };
      view.rerender(<KanjiDetail literal="猫" />);
      await settle();
      expect(line()).toBe("Could not be loaded: stroke order.");
      h.databases = { ...h.databases, strokesDb: strokeFile(strokes) };
      view.rerender(<KanjiDetail literal="猫" />);
      await settle();
      expect(line()).toBeUndefined();
    });

    it("are not named where there are none", async () => {
      addKanji("猫");
      h.databases = { ...h.databases, strokesDb: strokeFile(strokes) };
      await open(<KanjiDetail literal="猫" />);
      expect(line()).toBeUndefined();
    });
  });

  it("shows the level that it is listed by, and before version 29 that by words", async () => {
    addKanji("机");
    dict.exec("UPDATE kanji_characters SET jlpt_level = 5");
    await open(<KanjiDetail literal="机" />);
    expect(text()).toContain("JLPT N5");
    cleanup();
    dict.exec(`ALTER TABLE kanji_characters ADD COLUMN jlpt_list_level INTEGER;
      UPDATE kanji_characters SET jlpt_list_level = 3`);
    await open(<KanjiDetail literal="机" />);
    expect(text()).toContain("JLPT N3");
    expect(text()).not.toContain("N5");
  });

  it("heads each word with a spelling that has the kanji", async () => {
    addKanji("永");
    addWord(1, ["長い", "永い"], 3);
    addWord(2, ["末長く", ["末なが久", "sK"], "末永く"], 2);
    addWord(3, ["永遠"], 1);
    await open(<KanjiDetail literal="永" />);
    expect(cards()).toEqual(["永いよみ1", "末永くよみ2", "永遠よみ3"]);
  });

  it("leaves out a word whose spelling with the kanji its page does not show", async () => {
    addKanji("永");
    addWord(1, ["長い", ["永い", "sK"]]);
    addWord(2, ["永遠"]);
    await open(<KanjiDetail literal="永" />);
    expect(cards()).toEqual(["永遠よみ2"]);
  });

  it.each([
    ["with details", "轉", ["転送", ["轉送", "sK"]], "轉送 for 転送"],
    [
      "without details",
      "內",
      [
        ["內緒", "sK"],
        ["国内", "oK"],
      ],
      "內緒 for 国内",
    ],
    ["of a word in kana", "听", [["听", "sK"]], "听 for よみ1"],
  ] as [string, string, (string | [string, ...string[]])[], string][])(
    "says that a kanji %s is only in spellings for searching",
    async (_case, literal, spellings, pair) => {
      if (literal !== "內") addKanji(literal);
      addWord(1, spellings, 2);
      addWord(2, ["他", [`${literal}他`, "sK"]], 1);
      await open(<KanjiDetail literal={literal} />);
      expect(cards()).toEqual([]);
      expect(text()).toContain(
        `It is only in spellings of words that are kept for searching, such as ${pair}.`,
      );
    },
  );

  it("does not say so while only the small dictionary is there, or if a word has it", async () => {
    addKanji("轉");
    addWord(1, ["転送", ["轉送", "sK"]]);
    dict.exec("UPDATE entries SET common = 1");
    const view = await open(<KanjiDetail literal="轉" />);
    expect(text()).not.toContain("kept for searching");
    view.unmount();

    addWord(2, ["轉"]);
    await open(<KanjiDetail literal="轉" />);
    expect(cards()).toEqual(["轉よみ2"]);
    expect(text()).not.toContain("kept for searching");
  });

  it("goes by the full dictionary, even if the small one answers after it", async () => {
    addKanji("轉");
    addWord(1, ["転送", ["轉送", "sK"]]);
    let release = () => {};
    const late = new Promise<void>((resolve) => (release = resolve));
    const small = { getAllAsync: () => late.then(() => []), getFirstAsync: () => late };
    h.databases = { ...h.databases, dictDb: small };
    const view = await open(<KanjiDetail literal="轉" />);
    h.databases = { ...h.databases, dictDb: adapter(dict) };
    view.rerender(<KanjiDetail literal="轉" />);
    await settle();
    expect(text()).toContain("轉送 for 転送");
    release();
    await settle();
    expect(text()).toContain("轉送 for 転送");
  });

  it("says how many words and kanji there are if it does not show them all", async () => {
    addKanji("木", "木");
    for (const literal of someKanji(31)) addKanji(literal, "木");
    for (let id = 1; id <= 42; id++) addWord(id, [`木${id}`, `木々${id}`]);
    await open(<KanjiDetail literal="木" />);
    expect(text()).toContain("Used as Component in · first 30 of 31");
    expect(text()).toContain("Words · first 30 of 42");
    expect(cards()).toHaveLength(30);
    for (const button of screen.getAllByText(/^Show \d+ more$/)) fireEvent.click(button);
    await settle();
    expect(text()).toMatch(/Used as Component in(?! ·)/);
    expect(text()).toMatch(/Words(?! ·)/);
    expect(screen.queryByText(/^Show \d+ more$/)).toBeNull();
    expect(cards()).toHaveLength(42);
  });

  it("says so if more of them cannot be loaded, keeps those that are there, and tries again", async () => {
    addKanji("木", "木");
    for (let id = 1; id <= 42; id++) addWord(id, [`木${id}`]);
    await open(<KanjiDetail literal="木" />);
    dict.exec("ALTER TABLE kanji RENAME TO lost");
    fireEvent.click(screen.getByText("Show 12 more"));
    await settle();
    expect(text()).toContain("Could not be loaded: words.");
    expect(text()).toContain("More could not be loaded.");
    expect(cards()).toHaveLength(30);
    dict.exec("ALTER TABLE lost RENAME TO kanji");
    fireEvent.click(screen.getAllByText("Try again").at(-1)!);
    await settle();
    expect(text()).not.toContain("could not be loaded");
    expect(cards()).toHaveLength(42);
  });

  it("says so of the kanji that it is a part of as well", async () => {
    addKanji("木", "木");
    for (const literal of someKanji(31)) addKanji(literal, "木");
    await open(<KanjiDetail literal="木" />);
    dict.exec("ALTER TABLE kanji_radicals RENAME TO lost");
    fireEvent.click(screen.getByText("Show 1 more"));
    await settle();
    expect(text()).toContain("Could not be loaded: kanji with this component.");
    expect(text()).toContain("More could not be loaded.");
  });

  it("drops what answers late for the kanji before this one", async () => {
    addKanji("猫", "田");
    addKanji("犬", "大");
    addKanji("描", "猫");
    addKanji("状", "犬");
    dict.exec("INSERT INTO kanji_similarity VALUES ('猫', '末', 0.65, 1), ('犬', '米', 0.6, 1)");
    addWord(1, ["猫"]);
    addWord(2, ["犬"]);
    let release = () => {};
    answer = new Promise((resolve) => (release = resolve));
    const view = await open(<KanjiDetail literal="猫" />);
    const first = release;
    answer = Promise.resolve();
    view.rerender(<KanjiDetail literal="犬" />);
    await settle();
    expect(section("Components")).toEqual(["大"]);
    first();
    await settle();
    expect(section("Components")).toEqual(["大"]);
    expect(cards()).toEqual(["犬よみ2"]);
    expect(text()).toContain("状");
    expect(text()).toContain("Similar Visually米");
    expect(text()).not.toMatch(/猫|描|末/);
  });

  it("keeps the meanings of its components if those for the kanji before come late", async () => {
    for (const [literal, part, meaning] of [
      ["猫", "田", "field"],
      ["犬", "大", "big"],
    ]) {
      addKanji(literal, part);
      addKanji(part);
      const meanings = JSON.stringify([meaning]);
      dict
        .prepare("UPDATE kanji_characters SET meanings = ? WHERE literal = ?")
        .run(meanings, part);
    }
    const real = adapter(dict);
    let release = () => {};
    const late = new Promise<void>((resolve) => (release = resolve));
    const getAllAsync = async (sql: string, params: unknown[] = []) => {
      if (/FROM kanji_characters WHERE literal IN/.test(sql) && params.includes("田")) await late;
      return real.getAllAsync(sql, params);
    };
    h.databases = { ...h.databases, dictDb: { ...real, getAllAsync } };
    const view = await open(<KanjiDetail literal="猫" />);
    expect(section("Components")).toEqual(["田"]);
    view.rerender(<KanjiDetail literal="犬" />);
    await settle();
    expect(section("Components")).toEqual(["大big"]);
    release();
    await settle();
    expect(section("Components")).toEqual(["大big"]);
  });

  it("names what cannot be loaded also where there are no details", async () => {
    for (let id = 1; id <= 31; id++) addWord(id, [`內${id}`]);
    await open(<KanjiDetail literal="內" />);
    dict.exec("ALTER TABLE kanji RENAME TO lost");
    fireEvent.click(screen.getByText("Show 1 more"));
    await settle();
    expect(text()).toContain("The dictionary has no details on this kanji.");
    expect(text()).toContain("Could not be loaded: words.");
  });

  it("does not count them if it shows them all", async () => {
    addKanji("木", "木");
    for (const literal of someKanji(30)) addKanji(literal, "木");
    for (let id = 1; id <= 30; id++) addWord(id, [`木${id}`]);
    await open(<KanjiDetail literal="木" />);
    expect(text()).toContain("Used as Component in");
    expect(cards()).toHaveLength(30);
    expect(text()).not.toContain("first");
    for (const literal of someKanji(30)) expect(text()).toContain(literal);
  });
});

describe("the parts of a kanji", () => {
  it("have no chip for the note that the book has to say", async () => {
    addKanji("一");
    addPrimitives("一", { keyword: "Please consult book." });
    await open(<KanjiDetail literal="一" />);
    expect(text()).toContain("一");
    expect(section("Primitive Elements")).toBeNull();
  });

  it("keep the rest of a keyword with such a note, on the page and on a flashcard", async () => {
    addKanji("飲");
    addPrimitives(
      "飲",
      { id: 225, keyword: "food (old, please consult book.)" },
      { glyph: "欠", keyword: "lack" },
    );
    await open(<KanjiDetail literal="飲" />);
    expect(section("Primitive Elements")).toEqual(["food (old)", "lack"]);
    cleanup();

    const primitives = await getPrimitivesForKanjiAsync(h.databases.course!.db as never, "飲");
    await open(<PrimitiveChips primitives={primitives} />);
    expect(text()).toBe("food (old)lack");
  });

  it("are shown as they are, and not as the kanji that stands in for them", async () => {
    dict.exec(`INSERT INTO kanji_characters (literal, stroke_count, meanings) VALUES
      ('氵', 3, '["water"]'), ('毎', 6, '["every"]'), ('汁', 5, '["soup"]')`);
    addKanji("海", "毎", "汁");
    await open(<KanjiDetail literal="海" />);
    expect(section("Components")!.sort()).toEqual(["毎every", "氵water"].sort());
  });

  it("are listed on the page of the part, and not on that of the stand-in", async () => {
    addKanji("氵");
    addKanji("汁", "十", "汁");
    addKanji("海", "毎", "汁");
    await open(<KanjiDetail literal="氵" />);
    expect(section("Used as Component in")!.sort()).toEqual(["汁", "海"].sort());
    cleanup();
    await open(<KanjiDetail literal="汁" />);
    expect(section("Used as Component in")).toBeNull();
  });
});

describe("the top of a kanji page", () => {
  it.each([
    [0, []],
    [1, ["1 stroke"]],
    [2, ["2 strokes"]],
  ])("counts %i strokes as %j", async (count, badges) => {
    dict
      .prepare("INSERT INTO kanji_characters (literal, stroke_count) VALUES ('桼', ?)")
      .run(count);
    await open(<KanjiDetail literal="桼" />);
    expect(text()).toContain("桼");
    expect([...document.querySelectorAll("i")].map((badge) => badge.textContent)).toEqual(badges);
  });

  it("is followed by readings only if there are some", async () => {
    addKanji("桼");
    await open(<KanjiDetail literal="桼" />);
    expect(text()).toContain("桼");
    expect(text()).not.toContain("Readings");
    cleanup();
    dict.exec("UPDATE kanji_characters SET nanori = '[\"うるし\"]'");
    await open(<KanjiDetail literal="桼" />);
    expect(text()).toContain("ReadingsIn namesうるし");
  });
});

it("a word page spells out parts of speech and fields", async () => {
  addWord(1, ["端末"]);
  dict.exec(`UPDATE senses SET part_of_speech = '["pn","adv","vs"]', field = 'comp, food'`);
  await open(<WordDetail entryId={1} />);
  expect(text()).toContain("1. pronoun, adverb, suru verb");
  expect(text()).toContain("Field: computing, food and cooking");
});

describe("the counters on a word page", () => {
  beforeEach(() => addWord(1, ["鉛筆"]));

  it("come with the usual one first", async () => {
    addNounCounters([1, 2], [1, 1]);
    await open(<WordDetail entryId={1} />);
    expect(text()).toContain("Counters匹ひきsmall animals本ほんlong things");
  });

  it("are not there for a noun without any, nor without the extended data", async () => {
    addNounCounters([2, 1]);
    addWord(2, ["犬"]);
    await open(<WordDetail entryId={1} />);
    expect(text()).not.toContain("Counters");
    cleanup();
    h.databases = { ...h.databases, extendedDb: null };
    await open(<WordDetail entryId={2} />);
    expect(text()).toContain("犬");
    expect(text()).not.toContain("Counters");
  });

  it("are not there with an older dictionary, and that is no error", async () => {
    const warn = vi.spyOn(console, "warn");
    await open(<WordDetail entryId={1} />);
    expect(text()).toContain("鉛筆");
    expect(text()).not.toContain("Counters");
    expect(warn).not.toHaveBeenCalled();
  });

  it("do not come to the next word with a late answer", async () => {
    addNounCounters([1, 1]);
    addWord(2, ["犬"]);
    const view = await open(<WordDetail entryId={2} />);
    let release = () => {};
    answer = new Promise((resolve) => (release = resolve));
    view.rerender(<WordDetail entryId={1} />);
    answer = Promise.resolve();
    view.rerender(<WordDetail entryId={2} />);
    await settle();
    release();
    await settle();
    expect(text()).toContain("犬");
    expect(text()).not.toContain("Counters");
  });

  it("do not stay for the next word", async () => {
    addNounCounters([1, 1]);
    addWord(2, ["犬"]);
    const view = await open(<WordDetail entryId={1} />);
    expect(text()).toContain("Counters本");
    view.rerender(<WordDetail entryId={2} />);
    await settle();
    expect(text()).toContain("犬");
    expect(text()).not.toContain("Counters");
  });
});

describe("a counter page", () => {
  it("shows the counter and the words counted with it", async () => {
    addWord(1, ["槍"]);
    addWord(2, ["鉛筆"]);
    addWord(3, ["傘"]);
    dict.exec("UPDATE entries SET frequency = 100 * id WHERE id > 1");
    addNounCounters([1, 1], [2, 1], [3, 1]);
    await open(<CounterDetail counterId={1} />);
    expect(text()).toContain("本ほんlong things");
    expect(text()).toContain("Words counted with 本");
    expect(cards()).toEqual(["傘よみ3", "鉛筆よみ2", "槍よみ1"]);
  });

  it("leaves the words out where there are fewer than three", async () => {
    addWord(1, ["鉛筆"]);
    addWord(2, ["傘"]);
    addNounCounters([1, 1], [2, 1]);
    await open(<CounterDetail counterId={1} />);
    expect(text()).toContain("本ほんlong things");
    expect(text()).not.toContain("Words counted with");
    expect(cards()).toEqual([]);
  });

  it("has no words with an older dictionary, and that is no error", async () => {
    const warn = vi.spyOn(console, "warn");
    await open(<CounterDetail counterId={1} />);
    expect(text()).toContain("本ほんlong things");
    expect(text()).not.toContain("Words counted with");
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([9, 0, NaN])("says that there is no counter %s", async (id) => {
    await open(<CounterDetail counterId={id} />);
    expect(text()).toBe("This counter is not in the dictionary.");
  });

  it("says that the extended data will have it, and shows it once that is there", async () => {
    const { extendedDb } = h.databases;
    isExtendedInstalled.mockResolvedValue(false);
    h.databases = { ...h.databases, extendedDb: null };
    const view = await open(<CounterDetail counterId={1} />);
    expect(text()).toBe("This counter will be available once its data is downloaded.");
    h.databases = { ...h.databases, extendedDb };
    view.rerender(<CounterDetail counterId={1} />);
    await settle();
    expect(text()).toContain("long things");
  });

  it("does not speak of a download when the data is there but not open", async () => {
    const { extendedDb } = h.databases;
    isExtendedInstalled.mockResolvedValue(true);
    h.databases = { ...h.databases, extendedDb: null };
    const view = await open(<CounterDetail counterId={1} />);
    expect(text()).toBe("This counter will be available once its data is open.");

    h.databases = { ...h.databases, backgroundStatus: [{ key: "extended", state: "error" }] };
    view.rerender(<CounterDetail counterId={1} />);
    await settle();
    expect(text()).toMatch(/^This counter is not available, because its data could not be loaded/);
    fireEvent.click(screen.getByText("Try again"));
    expect(h.databases.retryBackgroundDownloads).toHaveBeenCalledOnce();

    h.databases = { ...h.databases, extendedDb };
    view.rerender(<CounterDetail counterId={1} />);
    await settle();
    expect(text()).toContain("long things");

    // Another window can take the databases over.
    h.databases = { ...h.databases, extendedDb: null };
    view.rerender(<CounterDetail counterId={1} />);
    await settle();
    expect(text()).toContain("long things");
  });

  it("says that it could not be loaded, but keeps one that is on the screen", async () => {
    const view = await open(<CounterDetail counterId={1} />);
    extended.exec("DROP TABLE counter_readings");
    h.databases = { ...h.databases, extendedDb: adapter(extended) };
    view.rerender(<CounterDetail counterId={1} />);
    await settle();
    expect(text()).toContain("long things");
    view.rerender(<CounterDetail counterId={2} />);
    await settle();
    expect(text()).toBe("This counter could not be loaded.");
  });

  it("says that it is loading, and does not show the counter before it", async () => {
    for (const id of [1, 2, 3]) addWord(id, [`鉛筆${id}`]);
    addNounCounters([1, 1], [2, 1], [3, 1]);
    const view = await open(<CounterDetail counterId={1} />);
    expect(cards()).toHaveLength(3);
    let release = () => {};
    answer = new Promise((resolve) => (release = resolve));
    view.rerender(<CounterDetail counterId={2} />);
    await settle();
    expect(text()).toBe("Loading counter...");
    release();
    await settle();
    expect(text()).toContain("small animals");
    expect(cards()).toEqual([]);
  });
});

describe("a name's page", () => {
  it("has its kind, its translation, and how else its kanji are read and it is written", async () => {
    await open(<NameDetail nameId={52} />);
    expect(text()).toContain("東ひがしSurnameHigashi");
    expect(text()).toContain("Other readings of 東あずまSurnameあきらGiven nameあがりName");
    expect(text()).toContain("ひがし is also written陽菓子日菓子");
    expect(text()).not.toContain("比嘉氏"); // of which no one is known
    expect(text()).not.toContain("usual"); // 109 to 90 says nothing
    const toCopy = [...document.querySelectorAll("[data-selectable=true]")];
    expect(toCopy.map((part) => part.textContent)).toEqual(["東", "ひがし", "Higashi"]);
  });

  it("knows a reading that the data has for several spellings at once", async () => {
    const view = await open(<NameDetail nameId={61} />);
    expect(text()).toContain("高木たかきSurnameTakakiAs a person's name usually read たかぎ.");
    expect(text()).toContain("Other readings of 高木たかぎSurnameこうきGiven nameたかぎPlace");
    expect(text()).not.toContain("たかぎやま");
    view.rerender(<NameDetail nameId={62} />);
    await settle();
    expect(text()).toContain("The usual reading as a person's name.");
    expect(text()).toContain("Other readings of 高木, 髙木たかきSurnameこうきGiven name");
  });

  it("has the other spellings of its own entry first, each with a row of its own", async () => {
    extended.exec(`DELETE FROM names WHERE id IN (62, 64);
      INSERT INTO names (id, kanji, kana, name_type, translation, name_freq) VALUES
        (62, '高木', 'たかぎ', 'surname', 'Takagi', 278), (10000062, '髙木', 'たかぎ', 'surname', 'Takagi', 17),
        (66, '鷹木', 'たかぎ', 'surname', 'Takagi', 30), (67, '周潤發', 'しゅうじゅんはつ', 'person', 'Chow Yun-fat', NULL),
        (10000067, '周潤發', 'チョウユンファ', 'person', 'Chow Yun-fat', NULL),
        (68, NULL, 'ヴェネツィア', 'place', 'Venice', NULL), (10000068, NULL, 'ベネチア', 'place', 'Venice', NULL)`);
    const view = await open(<NameDetail nameId={62} />);
    expect(text()).toContain("たかぎ is also written髙木鷹木");
    for (const [id, shown] of [
      [10000062, "たかぎ is also written高木鷹木"],
      [67, "Other readings of 周潤發チョウユンファ"],
      [68, "ヴェネツィア is also writtenベネチア"],
      [10000068, "ベネチア is also writtenヴェネツィア"],
    ] as const) {
      view.rerender(<NameDetail nameId={id} />);
      await settle();
      expect(text()).toContain(shown);
    }
  });

  it("calls no reading the usual one where only a few people are known", async () => {
    extended.exec("INSERT INTO names (id, kanji, kana) VALUES (59, '陽菓子', 'ようかし')");
    await open(<NameDetail nameId={57} />);
    expect(text()).toContain("Other readings of 陽菓子ようかし");
    expect(text()).not.toContain("usual");
  });

  it("has no more than the name for one in kana", async () => {
    await open(<NameDetail nameId={58} />);
    expect(text()).toBe("マリアFemale nameMaria");
  });

  it("is there with data that counts no people, and says if there is no such name", async () => {
    extended.exec("ALTER TABLE names DROP COLUMN name_freq");
    const view = await open(<NameDetail nameId={52} />);
    expect(text()).toContain("Other readings of 東あがりNameあずまSurnameあきらGiven name");
    expect(text()).not.toMatch(/usual|also written/);
    view.rerender(<NameDetail nameId={9} />);
    await settle();
    expect(text()).toBe("This name is not in the dictionary.");
  });
});

it("a primitive's page counts one stroke as one", async () => {
  strokes.exec("UPDATE primitives SET strokes = 1");
  h.databases = { ...h.databases, course: { frames: new Map(), db: adapter(strokes) } };
  await open(<PrimitiveDetail primitiveId={7} />);
  expect(text()).toContain("· 1 stroke");
  expect(text()).not.toContain("strokes");
});

it("a primitive's page shows every kanji it is in", async () => {
  for (const literal of someKanji(165)) {
    addKanji(literal);
    strokes
      .prepare("INSERT INTO kanji_primitives (literal, position, primitive_id) VALUES (?, 0, 7)")
      .run(literal);
  }
  h.databases = { ...h.databases, course: { frames: new Map(), db: adapter(strokes) } };
  await open(<PrimitiveDetail primitiveId={7} />);
  expect(text()).toContain("Appears in 165 kanji");
  for (const literal of someKanji(165)) expect(text()).toContain(literal);
});
