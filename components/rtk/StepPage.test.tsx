// @vitest-environment jsdom

/**
 * Whether a learner with a low window gets on in the course: the real steps on the real
 * react-native-web. jsdom has no layout, so a stand-in tells the page that its content has grown.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KanjiPrimitive } from "@/db/types";
import type { CourseFrame } from "@/lib/rtk-course";

const h = vi.hoisted(() => {
  vi.stubGlobal("__DEV__", false);
  const h = { resized: () => {} };
  const seen = new Set<Element>();
  window.ResizeObserver = class {
    constructor(tell: ResizeObserverCallback) {
      h.resized = () =>
        tell(
          [...seen].map((target) => ({ target }) as never),
          this as never,
        );
    }
    observe = (el: Element) => void seen.add(el);
    unobserve = (el: Element) => void seen.delete(el);
    disconnect() {}
  };
  return h;
});

vi.stubGlobal("React", React);
vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("react-native")),
  ...(await vi.importActual<object>("react-native-web")),
}));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ dictDb: null, strokesDb: null }) }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => null }));
vi.mock("react-native-svg", () => ({ default: () => null, Path: () => null }));
vi.mock("@/lib/icons", () => ({ Check: () => null, X: () => null }));
vi.mock("@/components/MnemonicText", () => ({
  MnemonicText: ({ mnemonic }: { mnemonic: string }) => mnemonic,
}));

import { AssembleDrill } from "@/components/rtk/AssembleDrill";
import { ChoiceDrill } from "@/components/rtk/ChoiceDrill";
import { ClozeDrill } from "@/components/rtk/ClozeDrill";
import { MeetFrame } from "@/components/rtk/MeetFrame";
import { WriteDrill } from "@/components/rtk/WriteDrill";

const frame = (literal: string, index: number): CourseFrame => ({
  literal,
  index,
  keyword: `kw-${literal}`,
  lesson: 1,
});
const part = (position: number, glyph: string): KanjiPrimitive => ({
  position,
  glyph,
  primitiveId: null,
  keyword: `kw-${glyph}`,
  isPrimitive: false,
  displayGlyph: null,
});
const FRAME = frame("宣", 180);
const STORY = Array.from({ length: 10 }, (_, i) => `Line ${i} about kw-宣.`).join("\n");
const primitives = [part(1, "宀"), part(2, "亘")];
const answers = { onAnswer: () => {}, onDone: () => {}, onUnaskable: () => {} };

const choice = (
  <ChoiceDrill
    {...answers}
    prompt="keyword"
    frame={FRAME}
    keyword={null}
    similar={[frame("目", 15), frame("白", 37), frame("田", 14)]}
    unit={[]}
    story={STORY}
    primitives={primitives}
  />
);
const assemble = (
  <AssembleDrill {...answers} frame={FRAME} keyword={null} primitives={primitives} pool={[]} />
);
const cloze = (
  <ClozeDrill
    {...answers}
    frame={FRAME}
    keyword={null}
    story={STORY}
    primitives={primitives}
    synonyms={[]}
  />
);
const meet = (
  <MeetFrame
    frame={FRAME}
    primitives={primitives}
    keyword={null}
    story={STORY}
    generation={{ literal: null, story: null, loading: false, message: null, attempt: 0 } as never}
    canGenerate
    onGenerate={() => {}}
    onSave={() => {}}
    onKeyword={async () => {}}
    onKeep={() => {}}
    onSkip={() => {}}
  />
);

/** What scrolls around an element. */
function scroller(el: Element) {
  let up: Element | null = el;
  while (up && getComputedStyle(up).overflowY !== "auto") up = up.parentElement;
  return up;
}

const scrollTo = vi.fn();
beforeEach(() => {
  scrollTo.mockClear();
  Element.prototype.scroll = scrollTo;
});
afterEach(cleanup);

/** The page has become taller. */
const grow = () =>
  act(async () => {
    h.resized();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

describe.each([
  ["Which one is this?", choice, () => fireEvent.click(screen.getByText("目"))],
  ["Tap its parts, in writing order", assemble, () => fireEvent.click(screen.getByText("kw-亘"))],
  [
    "Your story, with the keyword missing",
    cloze,
    () => {
      const input = screen.getByPlaceholderText("the missing keyword");
      fireEvent.change(input, { target: { value: "nonsense" } });
      fireEvent.click(screen.getByText("Check"));
    },
  ],
])("%s", (_question, step, answerWrongly) => {
  it("scrolls, and once to its end after a wrong answer", async () => {
    render(step);
    await grow();
    expect(scrollTo).not.toHaveBeenCalled();
    answerWrongly();
    await grow();
    expect(scroller(screen.getByText("Got it"))).not.toBeNull();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    // As when the window gets narrower, while the learner reads the rest.
    await grow();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
});

it("stays where it is after a right answer", async () => {
  render(choice);
  fireEvent.click(screen.getByText("宣"));
  await grow();
  expect(scrollTo).not.toHaveBeenCalled();
});

it("scrolls the page of a new frame, but not by itself", async () => {
  render(meet);
  await grow();
  for (const label of ["Edit it", "Generate", "Next kanji"])
    expect(scroller(screen.getByText(label))).not.toBeNull();
  fireEvent.click(screen.getByText("Edit it"));
  await grow();
  expect(scroller(screen.getByText("Save"))).not.toBeNull();
  expect(scrollTo).not.toHaveBeenCalled();
});

it("does not scroll the page to draw on", () => {
  render(
    <WriteDrill frame={FRAME} keyword={null} strokes={[]} onAnswer={() => {}} onDone={() => {}} />,
  );
  expect(scroller(screen.getByText("Show me"))).toBeNull();
});
