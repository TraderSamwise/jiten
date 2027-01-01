// @vitest-environment jsdom

/** Right and wrong are told by more than green and red. */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const box = vi.hoisted(
  () =>
    ({ className, children }: { className?: string; children?: React.ReactNode }) =>
      React.createElement("div", { className }, children),
);
vi.stubGlobal("React", React);
vi.mock("react-native", () => ({ View: box }));
vi.mock("@/components/ui/text", () => ({ Text: box }));
vi.mock("@/components/ui/pressable", () => ({
  Pressable: ({ accessibilityLabel, children }: Record<string, React.ReactNode>) => (
    <button aria-label={accessibilityLabel as string}>{children}</button>
  ),
}));
vi.mock("@/lib/icons", () => ({
  Check: () => <i>tick</i>,
  X: () => <i>cross</i>,
}));

import { SentenceView } from "./context-game/SentenceView";
import { ChoiceGrid } from "./fill-blank/ChoiceGrid";
import { GameTally } from "./GameTally";
import { letterClass } from "./typing-colors";

afterEach(cleanup);

const options = ["猫", "犬", "鳥"].map((word) => ({ word, surface: word, reading: "よみ" }));
/** The sign at each choice. */
function signs(chosenIndex: number | null) {
  const grid = { options, answerIndex: 0, showFurigana: false, onChoose: () => {} };
  const { container } = render(<ChoiceGrid {...grid} chosenIndex={chosenIndex} />);
  return [...container.querySelectorAll("button")].map(
    (choice) => choice.querySelector("i")?.textContent ?? "",
  );
}

describe("the choices of Fill in the Blank", () => {
  it("have no sign before the answer", () => expect(signs(null)).toEqual(["", "", ""]));
  it("have a tick at a right one", () => expect(signs(0)).toEqual(["tick", "", ""]));
  it("have a cross at a wrong one, and a tick at the answer", () =>
    expect(signs(1)).toEqual(["tick", "cross", ""]));

  it("have it in the corner, where it moves no text and covers none", () => {
    const grid = { options, answerIndex: 0, showFurigana: false, onChoose: () => {} };
    const { container } = render(<ChoiceGrid {...grid} chosenIndex={0} />);
    const classes = container.querySelector("i")!.parentElement!.className.split(" ");
    expect(classes).toEqual(expect.arrayContaining(["absolute", "top-1"]));
  });
});

describe("a letter that is typed", () => {
  it("is underlined if it is wrong, in the reading and in the word", () => {
    for (const wrong of ["wrong", "red"] as const)
      expect(letterClass(wrong).split(" ")).toContain("underline");
  });

  it("is not underlined otherwise, and keeps the colour that it has where it is", () => {
    for (const other of [
      "correct",
      "green",
      "pending",
      "untyped",
      "default",
      null,
      undefined,
    ] as const)
      expect(letterClass(other)).not.toContain("underline");
    expect(letterClass("untyped")).toBe("text-muted-foreground");
    expect(letterClass("default", "text-foreground")).toBe("text-foreground");
  });
});

it.each([
  ["while it is asked", false, false, false],
  ["once it was given up, though nothing was typed", true, false, true],
  ["once it was right", true, true, false],
])("the word of a sentence: %s", (_, completed, correct, isUnderlined) => {
  const sentence = { sentence: "猫がいる。", targetSurface: "猫", english: "" };
  const { getByText } = render(
    <SentenceView
      sentence={sentence as React.ComponentProps<typeof SentenceView>["sentence"]}
      reading="ねこ"
      statuses={["untyped", "untyped"]}
      revealed={false}
      completed={completed}
      correct={correct}
      showEnglish={false}
    />,
  );
  expect(getByText("猫").className.split(" ").includes("underline")).toBe(isUnderlined);
});

it("the result of a game can take two lines", () => {
  const { container } = render(<GameTally correct={120} assisted={15} wrong={20} />);
  expect(container.textContent).toBe("120 correct15 assisted20 wrong");
  expect((container.firstChild as Element).className.split(" ")).toContain("flex-wrap");
  cleanup();
  expect(render(<GameTally correct={1} wrong={0} />).container.textContent).toBe(
    "1 correct0 wrong",
  );
});
