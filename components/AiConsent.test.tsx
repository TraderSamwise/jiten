// @vitest-environment jsdom

/** The question before text goes to OpenAI, as the user meets it. The request is the real one. */
import React from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => {
  // jsdom lacks it, and React would then wait for the event under an old name.
  window.AnimationEvent ??= Event as unknown as typeof AnimationEvent;
  return { isSignedIn: true, userId: "ann" as string | null };
});

vi.stubGlobal("React", React);
vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("react-native")),
  ...(await vi.importActual<object>("react-native-web")),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => auth }));

import { AiConsent, AiSettingsCard } from "@/components/AiConsent";
import { useFlagsStore } from "@/stores/flags";
import { requestWordExampleSentences } from "@/lib/word-examples";

const ANSWER = { examples: [{ japanese: "猫だ", reading: "ねこだ", english: "A cat.", note: "" }] };
const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ result: ANSWER }));

/** Uses a feature. `outcome` is what the user gets of it. */
async function use(word = "猫") {
  const use = { outcome: "waiting" };
  requestWordExampleSentences({
    apiBaseUrl: "https://api.example.com",
    getToken: async () => "token",
    input: { word },
  }).then(
    () => (use.outcome = "answered"),
    (err: Error) => (use.outcome = err.message),
  );
  await settle();
  return use;
}
async function settle() {
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
  // react-native-web shows and removes a dialog at the end of its animation, which jsdom lacks.
  const modal = document.querySelector('[aria-modal="true"]') ?? question();
  for (let el = modal; el && el !== document.body; el = el.parentElement)
    fireEvent.animationEnd(el);
}
const question = () => document.querySelector<HTMLElement>('[role="dialog"]');
async function press(label: string) {
  fireEvent.click(within(question()!).getByText(label));
  await settle();
}
/** The app of one account, as the root layout mounts it. */
async function openAs(userId: string | null) {
  Object.assign(auth, { userId, isSignedIn: !!userId });
  const app = render(
    <React.Fragment key={userId}>
      <AiConsent />
      {userId && <AiSettingsCard />}
    </React.Fragment>,
  );
  await settle();
  return app;
}
const toggle = () => screen.getByRole<HTMLInputElement>("switch", { name: "Allow AI features" });

let accounts = 0;
let ann: string;
beforeEach(() => {
  // The settings outlive a test, and an answer counts for one account.
  ann = `ann${++accounts}`;
  send.mockClear();
  vi.stubGlobal("fetch", send);
});
afterEach(cleanup);

it("says what goes to whom, and sends nothing before Allow", async () => {
  await openAs(ann);
  expect(question()).toBeNull();
  const examples = await use();
  const text = question()!.textContent;
  for (const part of ["OpenAI", "the text you selected", "the words", "part of speech", "optional"])
    expect(text).toContain(part);
  // The stories are the course's.
  expect(text).not.toMatch(/keyword|kanji/);
  act(() => useFlagsStore.setState({ account: ["rtk"] }));
  expect(question()!.textContent).toContain("its keyword");
  act(() => useFlagsStore.setState({ account: [] }));
  expect(examples.outcome).toBe("waiting");
  expect(send).not.toHaveBeenCalled();

  await press("Allow");
  expect(examples.outcome).toBe("answered");
  expect(question()).toBeNull();
  expect((await use()).outcome).toBe("answered");
  expect(send).toHaveBeenCalledTimes(2);
});

it("leaves the feature unused after Not now, and asks at the next use", async () => {
  await openAs(ann);
  const examples = await use();
  await press("Not now");
  expect(examples.outcome).toMatch(/nothing was sent/);
  expect(question()).toBeNull();
  await use();
  expect(question()).not.toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it("asks once for all that wait", async () => {
  await openAs(ann);
  const both = [await use("猫"), await use("犬")];
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await press("Allow");
  expect(both.map(({ outcome }) => outcome)).toEqual(["answered", "answered"]);
});

it("keeps the answer for the account, and asks another one", async () => {
  const app = await openAs(ann);
  await use();
  await press("Allow");
  app.unmount();
  // For after a restart.
  expect(await AsyncStorage.getItem("settings")).toContain(`"${ann}"`);

  const other = await openAs(`${ann}-other`);
  await use();
  expect(question()).not.toBeNull();
  other.unmount();

  await openAs(ann);
  expect((await use()).outcome).toBe("answered");
  expect(question()).toBeNull();
});

it("takes a change of account for no answer", async () => {
  const app = await openAs(ann);
  const examples = await use();
  app.unmount();
  await settle();
  expect(examples.outcome).toMatch(/nothing was sent/);
  expect(send).not.toHaveBeenCalled();
});

it("tells someone without an account to sign in, and does not ask", async () => {
  await openAs(null);
  expect((await use()).outcome).toMatch(/^Sign in/);
  expect(question()).toBeNull();
});

it("can be changed in Settings", async () => {
  await openAs(ann);
  expect(toggle().checked).toBe(false);
  fireEvent.click(toggle());
  await settle();
  expect(toggle().checked).toBe(true);
  expect((await use()).outcome).toBe("answered");

  fireEvent.click(toggle());
  await settle();
  await use();
  expect(question()).not.toBeNull();
  expect(send).toHaveBeenCalledTimes(1);

  await press("Allow");
  expect(toggle().checked).toBe(true);
});
