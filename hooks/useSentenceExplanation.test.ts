// @vitest-environment jsdom
/** Every request is paid for before the AI is asked, so a second tap must not send a second one. */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/reader-explain", () => ({ requestReaderSentenceExplanation: vi.fn() }));

import {
  requestReaderSentenceExplanation,
  type ReaderSentenceExplanation,
} from "@/lib/reader-explain";
import { useSentenceExplanation } from "./useSentenceExplanation";

const asked = vi.mocked(requestReaderSentenceExplanation);
let answers: { resolve(result: ReaderSentenceExplanation): void; reject(err: Error): void }[];

const explanationOf = (translation: string): ReaderSentenceExplanation => ({
  summary: "",
  translation,
  grammar: [],
  vocabulary: [],
  notes: [],
});
const open = () =>
  renderHook(() => useSentenceExplanation({ getToken: async () => "token", bookTitle: null }))
    .result;

beforeEach(() => {
  answers = [];
  asked.mockReset();
  asked.mockImplementation(
    () => new Promise((resolve, reject) => void answers.push({ resolve, reject })),
  );
});

it("asks once, however often Explain is tapped", async () => {
  const hook = open();
  await act(async () => {
    void hook.current.explain("猫だ");
    void hook.current.explain(" 猫だ ");
  });
  await act(async () => void hook.current.explain("猫だ"));
  expect(asked).toHaveBeenCalledTimes(1);
  expect(hook.current.explanation).toEqual({ status: "loading", selectedText: "猫だ" });

  const result = explanationOf("It is a cat.");
  await act(async () => answers[0].resolve(result));
  expect(hook.current.explanation).toEqual({ status: "ready", selectedText: "猫だ", result });
  await act(async () => void hook.current.explain("猫だ"));
  expect(asked).toHaveBeenCalledTimes(1);
  expect(hook.current.explanation).toMatchObject({ status: "ready" });
});

it("shows the answer that was on its way when the popup is closed and opened again", async () => {
  const hook = open();
  await act(async () => void hook.current.explain("猫だ"));
  act(() => hook.current.close());
  expect(hook.current.explanation).toEqual({ status: "idle" });
  await act(async () => void hook.current.explain("猫だ"));
  await act(async () => answers[0].resolve(explanationOf("It is a cat.")));
  expect(asked).toHaveBeenCalledTimes(1);
  expect(hook.current.explanation).toMatchObject({ status: "ready" });
});

it("stays closed when the answer comes late", async () => {
  const hook = open();
  await act(async () => void hook.current.explain("猫だ"));
  act(() => hook.current.close());
  await act(async () => answers[0].resolve(explanationOf("It is a cat.")));
  expect(hook.current.explanation).toEqual({ status: "idle" });
});

it("asks again after a failure", async () => {
  const hook = open();
  await act(async () => void hook.current.explain("猫だ"));
  await act(async () => answers[0].reject(new Error("Try again.")));
  expect(hook.current.explanation).toEqual({
    status: "error",
    selectedText: "猫だ",
    message: "Try again.",
  });
  await act(async () => void hook.current.explain("猫だ"));
  expect(asked).toHaveBeenCalledTimes(2);
  expect(hook.current.explanation).toMatchObject({ status: "loading" });
});

it("explains another selection, whatever becomes of the one before", async () => {
  const hook = open();
  await act(async () => void hook.current.explain("猫だ"));
  await act(async () => void hook.current.explain("犬だ"));
  expect(asked).toHaveBeenCalledTimes(2);
  await act(async () => answers[1].resolve(explanationOf("It is a dog.")));
  await act(async () => answers[0].reject(new Error("Too late.")));
  expect(hook.current.explanation).toMatchObject({ status: "ready", selectedText: "犬だ" });
  await act(async () => void hook.current.explain("犬だ"));
  expect(asked).toHaveBeenCalledTimes(2);
});
