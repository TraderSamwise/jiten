// @vitest-environment jsdom

/** What the word, kanji and primitive pages show, read from small dictionaries by the real queries. */
import React from "react";
import Database from "better-sqlite3";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  databases: {
    dictDb: null as unknown,
    strokesDb: null as unknown,
    extendedDb: null,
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
    InteractionManager: {
      runAfterInteractions: (run: () => void) => {
        run();
        return { cancel() {} };
      },
    },
  };
});
vi.mock("expo-router", () => ({
  useRouter: () => ({ push() {} }),
  useNavigation: () => navigation,
}));
const navigation = vi.hoisted(() => ({ setOptions() {} }));
vi.mock("@react-navigation/native", () => ({ useFocusEffect() {} }));
vi.mock("@/lib/navigation", () => ({ useTabRouter: () => ({}) }));
vi.mock("@/lib/icons", () => ({ Bookmark: () => null, Pencil: () => null }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({}) }));
vi.mock("@/lib/env", () => ({ env: {} }));
const askForExamples = vi.hoisted(() => vi.fn());
vi.mock("@/lib/word-examples", () => ({ requestWordExampleSentences: askForExamples }));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ui/card", () => {
  const Card = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { Card, PressableCard: ({ children }: any) => <article>{children}</article> };
});
vi.mock("@/components/ui/badge", () => ({ Badge: () => null }));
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
vi.mock("@/db/provider", () => ({ useDatabase: () => h.databases }));
vi.mock("@tradersamwise/jiten-reader-react-native", async (original) => ({
  ...(await original<object>()),
  decomposeWord: async () => [],
}));

import { KanjiDetail } from "@/components/KanjiDetail";
import { PrimitiveDetail } from "@/components/PrimitiveDetail";
import { WordDetail } from "@/components/WordDetail";

let dict: Database.Database;
let strokes: Database.Database;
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
      priority INTEGER NOT NULL DEFAULT 0, jlpt_level INTEGER);
    CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT,
      common INTEGER NOT NULL DEFAULT 0, tags TEXT);
    CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, romaji TEXT,
      common INTEGER NOT NULL DEFAULT 0, tags TEXT);
    CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT,
      glosses TEXT, field TEXT, misc TEXT, info TEXT);
    CREATE TABLE pitch_accents (entry_id INTEGER, reading TEXT, pitch_number INTEGER);
    CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, grade INTEGER, stroke_count INTEGER,
      frequency_rank INTEGER, jlpt_level INTEGER, meanings TEXT, heisig_index INTEGER);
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
  answer = Promise.resolve();
  h.databases = { ...h.databases, dictDb: adapter(dict), strokesDb: null };
});
afterEach(() => {
  cleanup();
  dict.close();
  strokes.close();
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
  it("shows the words of a kanji that the dictionary has no details on", async () => {
    addWord(1, ["国内", ["國內", "oK"]]);
    await open(<KanjiDetail literal="內" />);
    expect(text()).toContain("The dictionary has no details on this kanji.");
    expect(text()).not.toContain("Loading");
    expect(cards()).toEqual(["國內よみ1"]);
  });

  it("says that a kanji could not be loaded", async () => {
    dict.exec("DROP TABLE kanji_characters");
    await open(<KanjiDetail literal="猫" />);
    expect(text()).toContain("This kanji could not be loaded.");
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

it("a primitive's page shows every kanji it is in", async () => {
  for (const literal of someKanji(165)) {
    addKanji(literal);
    strokes
      .prepare("INSERT INTO kanji_primitives (literal, position, primitive_id) VALUES (?, 0, 7)")
      .run(literal);
  }
  h.databases = { ...h.databases, strokesDb: adapter(strokes) };
  await open(<PrimitiveDetail primitiveId={7} />);
  expect(text()).toContain("Appears in 165 kanji");
  for (const literal of someKanji(165)) expect(text()).toContain(literal);
});
