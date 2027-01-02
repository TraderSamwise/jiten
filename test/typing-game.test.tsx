// @vitest-environment jsdom

/** The typing game as it is played, against what it leaves in the statistics. */
import { act, fireEvent, screen } from "@testing-library/react";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  comeBack,
  coverPage,
  giveOtherReadings,
  has,
  holdDictionary,
  holdUserDb,
  keyboardRoom,
  lackWords,
  leaveStudy,
  onMarkDirty,
  openBench,
  openScreen,
  press,
  reading,
  settle,
  useStudyClock,
  wait,
  writeInKana,
  type StudyBench,
} from "./study-screen";
import { getDefaultStore } from "jotai";
import * as search from "@/db/search";
import { typingFuriganaModeAtom } from "@/stores/settings";
import { getDayShift } from "@/lib/day-boundary";
import { evaluateTypingInput } from "@/lib/typing-core";
import TypingGameScreen from "@/app/(tabs)/lists/typing-game";

beforeEach(() => useStudyClock("2026-03-10T10:00:00Z"));
afterEach(async () => {
  vi.restoreAllMocks();
  await press("X"); // or the next test would find this game under way
  await leaveStudy();
  vi.useRealTimers();
});

const input = () => screen.getByPlaceholderText("Type romaji...");
/** The words on this page, in the order they are asked. */
const page = () => [...document.body.textContent!.matchAll(/word(\d+)/g)].map((m) => Number(m[1]));

async function type(text: string) {
  fireEvent.change(input(), { target: { value: text } });
  await settle(5);
}

const events = async ({ db }: StudyBench) =>
  (
    await db.getAllAsync<{ entry_id: number; correct: number }>(
      "SELECT entry_id, correct FROM practice_events ORDER BY rowid",
    )
  ).map((row) => `${row.entry_id}:${row.correct}`);

const summary = ({ db }: StudyBench) =>
  db.getAllAsync("SELECT total_items, correct_count FROM practice_sessions");

async function start(words: number) {
  const bench = await openBench({ mode: "srs", words });
  await openScreen(TypingGameScreen);
  await press("Start");
  return bench;
}

describe("the pause after the last word of a page", () => {
  const WORDS = 50; // more than two pages of 21

  it("takes no more answers to that word, and skips no page", async () => {
    const bench = await start(WORDS);
    const asked: number[] = [];
    for (let pages = 0; pages < 5 && !has("Done!"); pages++) {
      for (const id of page()) {
        asked.push(id);
        await type(reading(id));
      }
      if (has("Done!")) break;
      // Typing on, before the next page is up.
      fireEvent.keyDown(input(), { key: "Backspace" });
      await type("まままま");
      await type("ままままま");
      await wait(1500);
    }
    expect(new Set(asked).size).toBe(WORDS);
    expect(await events(bench)).toEqual(asked.map((id) => `${id}:1`));
    expect(await summary(bench)).toEqual([{ total_items: WORDS, correct_count: WORDS }]);
  });
});

it("goes on with a page that was left right after its last word", async () => {
  const bench = await start(30);
  const first = page();
  for (const id of first) await type(reading(id));
  await leaveStudy();
  await wait(5000);
  await openScreen(TypingGameScreen);
  await wait(1500);
  const second = page();
  expect([...first, ...second].sort((a, b) => a - b)).toEqual(
    Array.from({ length: 30 }, (_, i) => i + 1),
  );
  for (const id of second) await type(reading(id));
  expect(has("Done!")).toBe(true);
  expect(await summary(bench)).toEqual([{ total_items: 30, correct_count: 30 }]);
});

it("skips no page when the dictionary goes away while the next one is read", async () => {
  await start(30);
  const first = page();
  for (const id of first) await type(reading(id));
  const { getEntries } = search;
  let answer = () => {};
  vi.spyOn(search, "getEntries").mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => (answer = resolve));
    return getEntries(...args);
  });
  await wait(1500);
  await holdDictionary(false);
  answer();
  await settle();
  expect(page()).toEqual(first);
  await holdDictionary(true);
  await wait(1500);
  expect([...first, ...page()].sort((a, b) => a - b)).toEqual(
    Array.from({ length: 30 }, (_, i) => i + 1),
  );
});

it("does not take Enter on a finished page for a hint to the next one", async () => {
  const bench = await start(30);
  for (const id of page()) await type(reading(id));
  await wait(700);
  fireEvent.keyDown(input(), { key: "Enter" });
  await settle();
  await wait(1500);
  await type(reading(page()[0]));
  const rows = await bench.db.getAllAsync(
    "SELECT assisted, day_shift FROM practice_events ORDER BY rowid",
  );
  expect(rows.at(-1)).toEqual({ assisted: 0, day_shift: getDayShift(new Date(), 3) });
});

describe("a reading that could still go on", () => {
  async function startWithReadings(...readings: string[]) {
    const getEntries = search.getEntries;
    vi.spyOn(search, "getEntries").mockImplementation(async (...args) =>
      (await getEntries(...args)).map((entry) => ({
        ...entry,
        kana: readings.map((text) => ({ text, romaji: null, common: true, tags: [] })),
      })),
    );
    return start(3);
  }
  const answers = ({ db }: StudyBench) =>
    db.getAllAsync("SELECT typed_answer, correct, response_ms FROM practice_events ORDER BY rowid");

  it("is taken after a pause, which is not the player's time, or with Enter", async () => {
    const bench = await startWithReadings("ほん");
    await wait(1000);
    await type("hon");
    expect(await answers(bench)).toEqual([]);
    await wait(500);
    expect(await answers(bench)).toEqual([{ typed_answer: "ほん", correct: 1, response_ms: 1000 }]);
    await type("hon");
    fireEvent.keyDown(input(), { key: "Enter" });
    await settle();
    expect(await answers(bench)).toHaveLength(2);
    await type("honn");
    expect(has("Done!")).toBe(true);
  });

  it("gives what follows it to the next word", async () => {
    const bench = await startWithReadings("アダプター", "アダプタ");
    await type("adaputa");
    await type("adaputaa");
    expect((input() as HTMLInputElement).value).toBe("a");
    await type("adaputa-");
    expect((input() as HTMLInputElement).value).toBe("");
    expect(await answers(bench)).toMatchObject([
      { typed_answer: "あだぷた", correct: 1 },
      { typed_answer: "あだぷたー", correct: 1 },
    ]);
  });

  it("does not bring back a game that is being left", async () => {
    await startWithReadings("ほん");
    await type("hon");
    await wait(450);
    fireEvent.click(screen.getByText("X"));
    await wait(100);
    await leaveStudy();
    await openScreen(TypingGameScreen);
    expect(has("Start")).toBe(true);
  });

  it("does not take a late Enter for a hint to the next word", async () => {
    const bench = await startWithReadings("ほん");
    await type("hon");
    await wait(510);
    fireEvent.keyDown(input(), { key: "Enter" });
    await settle();
    await type("honn");
    const assisted = () =>
      bench.db.getAllAsync("SELECT assisted FROM practice_events ORDER BY rowid");
    expect(await assisted()).toEqual([{ assisted: 0 }, { assisted: 0 }]);
    await wait(600);
    fireEvent.keyDown(input(), { key: "Enter" });
    await settle();
    await type("honn");
    expect((await assisted()).at(-1)).toEqual({ assisted: 1 });
  });

  it("does not finish a word the player went back to", async () => {
    const bench = await startWithReadings("ほん");
    await type("hon");
    await wait(500);
    fireEvent.keyDown(input(), { key: "Backspace" });
    await settle();
    await wait(2000);
    expect((input() as HTMLInputElement).value).toBe("hon");
    expect(await answers(bench)).toEqual([]);
  });
});

it("shows a word in kana as it is read, not its kanji", async () => {
  writeInKana(1);
  const bench = await start(1);
  expect(document.body.textContent).toContain(reading(1));
  expect(document.body.textContent).not.toContain("word1");
  await type(reading(1));
  expect(await events(bench)).toEqual(["1:1"]);
});

describe("going back to a word", () => {
  it("replaces its answer in the statistics", async () => {
    const bench = await start(2);
    const [first, second] = page();
    await type("まままま");
    fireEvent.keyDown(input(), { key: "Backspace" });
    await settle();
    await type(reading(first));
    await type(reading(second));
    expect(has("Done!")).toBe(true);
    expect(await events(bench)).toEqual([`${first}:1`, `${second}:1`]);
    expect(await summary(bench)).toMatchObject([{ total_items: 2 }]);
  });
});

it("takes back what a word was mixed up with, along with its answer", async () => {
  const bench = await start(3);
  const [first, other] = page();
  const confusions = () =>
    bench.db.getAllAsync(
      `SELECT entry_id_a FROM confusion_pairs WHERE deleted_at IS NULL
       UNION ALL SELECT entry_id_a FROM confusion_events`,
    );
  await type(reading(other));
  await settle();
  expect(await confusions()).toHaveLength(2);
  fireEvent.keyDown(input(), { key: "Backspace" });
  await settle();
  expect(await confusions()).toEqual([]);
  await type(reading(first));
  expect(await confusions()).toEqual([]);
});

describe("tells the sync", () => {
  /** What there was to send, each time the game told it. */
  const watch = ({ db }: StudyBench) => {
    const seen: Promise<{ sessions: number; pairs: number }>[] = [];
    onMarkDirty(() => {
      const query = `SELECT (SELECT COUNT(*) FROM practice_sessions) AS sessions,
        (SELECT COUNT(*) FROM confusion_pairs WHERE deleted_at IS NULL) AS pairs`;
      seen.push(db.getFirstAsync(query) as Promise<{ sessions: number; pairs: number }>);
    });
    return () => Promise.all(seen);
  };

  it("once the result of the game is stored", async () => {
    const bench = await start(2);
    const told = watch(bench);
    for (const id of page()) await type(reading(id));
    await settle();
    expect((await told()).at(-1)).toEqual({ sessions: 1, pairs: 0 });
  });

  it("once a word is mixed up, and once that is taken back", async () => {
    const bench = await start(4);
    const told = watch(bench);
    const [first, second, other] = page();
    await type(reading(first));
    await type(reading(other));
    await settle();
    expect((await told()).at(-1)).toEqual({ sessions: 0, pairs: 1 });
    fireEvent.keyDown(input(), { key: "Backspace" });
    await settle();
    expect((await told()).at(-1)).toEqual({ sessions: 0, pairs: 0 });
    // Nothing to send but the answer itself, which stays on the device.
    const before = (await told()).length;
    await type(reading(second));
    expect(await told()).toHaveLength(before);
  });

  it("of what is taken back, though the note of it on this device stays", async () => {
    const bench = await start(3);
    const told = watch(bench);
    await type(reading(page()[1]));
    await settle();
    bench.refuse((sql) => /delete from "confusion_events"/i.test(sql));
    fireEvent.keyDown(input(), { key: "Backspace" });
    await settle();
    expect((await told()).at(-1)).toEqual({ sessions: 0, pairs: 0 });
  });
});

describe("the time of the first word", () => {
  it("does not include choosing what to play", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await openScreen(TypingGameScreen);
    await wait(120_000);
    await press("Start");
    await wait(3000);
    await type(reading(1));
    expect(await bench.db.getAllAsync("SELECT response_ms FROM practice_events")).toEqual([
      { response_ms: 3000 },
    ]);
  });
});

it("says how to type what romaji of a textbook does not, and takes it so", async () => {
  await openBench({ mode: "srs", words: 1 });
  await openScreen(TypingGameScreen);
  const hint = "In romaji, コーヒー is ko-hi- and おんな is onnna.";
  expect(has(hint)).toBe(true);
  for (const [, word, romaji] of hint.matchAll(/([ぁ-ー]+) is ([a-z-]+)/g)) {
    const typed = { raw: romaji, target: word, acceptedReadings: [word], isKanaInput: false };
    expect(evaluateTypingInput(typed)).toMatchObject({ isCorrect: true, answer: { rest: "" } });
  }
});

describe("the reading of another word with the same spelling", () => {
  const TOLD = "word1 is also read にんき, but as another word. Type how this one is read.";
  async function startWithOther(words = 1) {
    giveOtherReadings({ 1: ["にんき"] });
    return start(words);
  }

  it("is neither right nor wrong, and the word goes on being asked", async () => {
    const bench = await startWithOther();
    for (const typed of ["n", "ni", "nin", "ninki"]) await type(typed);
    expect(has(TOLD)).toBe(false);
    await wait(500);
    expect(has(TOLD)).toBe(true);
    expect(input()).toHaveProperty("value", "");
    expect(await events(bench)).toEqual([]);
    await type("n");
    expect(has(TOLD)).toBe(false);
    await type(reading(1));
    expect(has("Done!")).toBe(true);
    const rows = await bench.db.getAllAsync("SELECT correct, assisted FROM practice_events");
    expect(rows).toEqual([{ correct: 1, assisted: 0 }]);
    expect(await bench.db.getAllAsync("SELECT * FROM confusion_events")).toEqual([]);
  });

  it("is told too when the player types on, as if it had been taken", async () => {
    const bench = await startWithOther();
    await type("ninki");
    await type("ninkis");
    await type("ninkish");
    await type("ninkishi");
    expect(has(TOLD)).toBe(true);
    await type("j"); // on the way already
    fireEvent.keyDown(input(), { key: "Backspace" });
    await settle();
    expect(input()).toHaveProperty("value", "");
    expect(has(TOLD)).toBe(true);
    expect(await events(bench)).toEqual([]);
    await wait(500);
    await type(reading(1));
    expect(await events(bench)).toEqual(["1:1"]);
  });

  it("is told at once with Enter, and the next Enter is no hint", async () => {
    const bench = await startWithOther();
    await type("ninki");
    fireEvent.keyDown(input(), { key: "Enter" });
    await settle();
    expect(has(TOLD)).toBe(true);
    fireEvent.keyDown(input(), { key: "Enter" });
    await settle();
    expect(has(TOLD)).toBe(false);
    await type(reading(1));
    const rows = await bench.db.getAllAsync("SELECT correct, assisted FROM practice_events");
    expect(rows).toEqual([{ correct: 1, assisted: 0 }]);
  });

  it("is shown as the dictionary has it, also with a last n", async () => {
    giveOtherReadings({ 1: ["キン"] });
    const bench = await start(1);
    await type("kin");
    await wait(500);
    expect(has("word1 is also read キン, but as another word. Type how this one is read.")).toBe(
      true,
    );
    expect(await events(bench)).toEqual([]);
  });

  it("drops what goes on behind it for as long as it goes on", async () => {
    const bench = await startWithOther();
    for (const typed of ["ninki", "ninkia"]) await type(typed);
    for (const letter of "tarashiizo") {
      await type(letter);
      await wait(200);
    }
    expect(has(TOLD)).toBe(true);
    expect(await events(bench)).toEqual([]);
    await wait(300);
    await type(reading(1));
    expect(await events(bench)).toEqual(["1:1"]);
  });

  it("does not undo the word before while the player takes letters back", async () => {
    giveOtherReadings({ 1: ["にんき"], 2: ["にんき"] });
    const bench = await start(2);
    const [first, second] = page();
    await type(reading(first));
    await type("ninki");
    await wait(600);
    const back = async (ms: number) => {
      fireEvent.keyDown(input(), { key: "Backspace" });
      await wait(ms);
    };
    for (let i = 0; i < 5; i++) await back(200);
    expect(await events(bench)).toEqual([`${first}:1`]);
    await wait(500);
    await back(600); // takes the line away
    expect(await events(bench)).toEqual([`${first}:1`]);
    await back(0);
    expect(await events(bench)).toEqual([]);
    await type(""); // has the answer of before
    for (const id of [first, second]) await type(reading(id));
    expect(await events(bench)).toEqual([`${first}:1`, `${second}:1`]);
  });

  it("leaves a mistake a mistake", async () => {
    const bench = await startWithOther();
    await type("nigate");
    expect(await events(bench)).toEqual(["1:0"]);
    expect(has(TOLD)).toBe(false);
  });
});

describe("help", () => {
  const sessions = ({ db }: StudyBench) =>
    db.getAllAsync("SELECT total_items, correct_count, duration_ms FROM practice_sessions");
  const answers = ({ db }: StudyBench) =>
    db.getAllAsync("SELECT correct, assisted FROM practice_events ORDER BY rowid");
  afterEach(() => getDefaultStore().set(typingFuriganaModeAtom, "auto"));

  it.each([
    ["is a reading that is shown from the start", false, { correct: 1, assisted: 1 }, 0],
    [
      "is none to a word in kana, which shows as much without",
      true,
      { correct: 1, assisted: 0 },
      1,
    ],
  ])("%s", async (_, isInKana, answer, graded) => {
    getDefaultStore().set(typingFuriganaModeAtom, "on");
    if (isInKana) writeInKana(1);
    const bench = await start(1);
    await wait(2000);
    await type(reading(1));
    expect(await answers(bench)).toEqual([answer]);
    expect(await sessions(bench)).toEqual([
      { total_items: graded, correct_count: graded, duration_ms: 2000 },
    ]);
  });

  it("is in no total of the session, and a mistake after it is", async () => {
    const bench = await start(3);
    const [a, b] = page();
    await type("ぬ");
    await type("");
    await type(reading(a));
    await type(reading(b));
    await type("ぬぬぬ");
    expect(has("Done!")).toBe(true);
    expect((await answers(bench))[0]).toEqual({ correct: 1, assisted: 1 });
    expect(await sessions(bench)).toMatchObject([{ total_items: 2, correct_count: 1 }]);
  });
});

it("stores what was answered when the game is given up, once", async () => {
  const bench = await start(5);
  const [a, b] = page();
  await type(reading(a));
  await type(reading(b));
  fireEvent.keyDown(input(), { key: "Backspace" }); // takes the second one back
  await settle();
  expect(await summary(bench)).toEqual([]);
  await press("X");
  await press("X");
  expect(await summary(bench)).toEqual([{ total_items: 1, correct_count: 1 }]);
});

describe("the time of a game", () => {
  const appIs = (state: string) =>
    act(async () =>
      (AppState as unknown as { _simulateChange(s: string): void })._simulateChange(state),
    );
  const times = async ({ db }: StudyBench) => ({
    answers: (
      await db.getAllAsync<{ response_ms: number }>("SELECT response_ms FROM practice_events")
    ).map((row) => row.response_ms),
    session: await db.getFirstAsync<{ duration_ms: number; started_at: string }>(
      "SELECT duration_ms, started_at FROM practice_sessions",
    ),
  });

  it("stands still while the app is away, and while the game is left", async () => {
    const bench = await start(2);
    const [a, b] = page();
    await wait(3000);
    await appIs("background");
    await wait(20 * 60_000);
    await appIs("active");
    await wait(1000);
    await type(reading(a));
    await leaveStudy();
    await wait(8 * 3_600_000);
    await openScreen(TypingGameScreen);
    await wait(2000);
    await type(reading(b));
    expect(has(/^2 words in 6s$/)).toBe(true);
    expect(has(/^20 words\/min$/)).toBe(true);
    const { answers, session } = await times(bench);
    expect(answers[0]).toBe(4000);
    expect(answers[1]).toBeGreaterThanOrEqual(2000);
    expect(answers[1]).toBeLessThan(2500);
    expect(session!.duration_ms).toBeLessThan(6500);
    // The sync finds a session by when it ended.
    expect(Date.parse(session!.started_at) + session!.duration_ms).toBe(Date.now());
  });
});

it("the clock goes on in a game that was closed and opened again while the app was away", async () => {
  const appIs = (state: string) =>
    act(async () =>
      (AppState as unknown as { _simulateChange(s: string): void })._simulateChange(state),
    );
  const bench = await start(1);
  await wait(3000);
  await appIs("background");
  await leaveStudy(); // as another window takes the databases
  await wait(60_000);
  await appIs("active");
  await openScreen(TypingGameScreen);
  await wait(5000);
  await type(reading(1));
  expect(has(/^1 word in 8s$/)).toBe(true);
  const [answer] = await bench.db.getAllAsync<{ response_ms: number }>(
    "SELECT response_ms FROM practice_events",
  );
  expect(answer.response_ms).toBeGreaterThanOrEqual(8000);
  expect(answer.response_ms).toBeLessThan(8500);
});

it("the clock stands still while the page of a word lies over the game", async () => {
  const bench = await start(1);
  await wait(3000);
  await coverPage();
  await wait(60_000);
  await comeBack();
  await wait(1000);
  await type(reading(1));
  expect(has(/^1 word in 4s$/)).toBe(true);
  const [answer] = await bench.db.getAllAsync("SELECT response_ms FROM practice_events");
  expect(answer).toEqual({ response_ms: 4000 });
});

it("stores the session once the database is back, with the time that was played", async () => {
  const bench = await start(1);
  await wait(3000);
  await holdUserDb(false);
  await type(reading(1));
  expect(has("Done!")).toBe(true);
  await wait(60_000);
  expect(await summary(bench)).toEqual([]);
  await holdUserDb(true);
  await holdUserDb(false);
  await holdUserDb(true);
  expect(await bench.db.getAllAsync("SELECT duration_ms FROM practice_sessions")).toEqual([
    { duration_ms: 3000 },
  ]);
});

it("has no time for an answer if the clock was set back meanwhile", async () => {
  const bench = await start(1);
  vi.setSystemTime(Date.now() - 3_600_000);
  await type(reading(1));
  expect(await bench.db.getAllAsync("SELECT response_ms FROM practice_events")).toEqual([
    { response_ms: null },
  ]);
});

describe("words that the dictionary lacks", () => {
  it("are not in the number of words, and named at the end", async () => {
    lackWords(2, 3);
    await start(3);
    expect(has(/^0\/1$/)).toBe(true);
    await type(reading(1));
    expect(has("Done!")).toBe(true);
    expect(has("2 more words of this list are not in the dictionary on this device.")).toBe(true);
  });

  it("are the reason if there is no game", async () => {
    lackWords(1, 2);
    await start(2);
    expect(has("None of these words are in the dictionary on this device.")).toBe(true);
    expect(has("Start")).toBe(true);
  });

  it("are not spoken of otherwise", async () => {
    await start(1);
    await type(reading(1));
    expect(has(/in the dictionary/)).toBe(false);
  });
});

describe("a reading that was seen before it was typed", () => {
  afterEach(() => getDefaultStore().set(typingFuriganaModeAtom, "auto"));
  const answers = ({ db }: StudyBench) =>
    db.getAllAsync("SELECT correct, assisted FROM practice_events ORDER BY rowid");

  it("is help, also if furigana is turned off in between", async () => {
    getDefaultStore().set(typingFuriganaModeAtom, "on");
    const bench = await start(1);
    await act(async () => getDefaultStore().set(typingFuriganaModeAtom, "off"));
    await type(reading(1));
    expect(await answers(bench)).toEqual([{ correct: 1, assisted: 1 }]);
  });
});

/**
 * React Native measures from the top of the screen, which has the inset and the header in it: with
 * an offset for them they would count twice, and leave as much above the keyboard. "height" goes by
 * the first layout, and on Android never settles once the window was turned.
 */
it("the game ends right above the keyboard", async () => {
  await start(2);
  expect(keyboardRoom()).toMatchObject({ behavior: "padding" });
  expect(keyboardRoom().keyboardVerticalOffset ?? 0).toBe(0);
});
