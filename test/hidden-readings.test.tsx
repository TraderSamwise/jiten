// @vitest-environment jsdom

/** That a reading the learner is to type is not read out to them. */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { heard } from "./heard";
import { closePage, openDatabases, openPage, settle } from "./real-pages";
import { fireEvent, screen } from "@testing-library/react";
import TypingGameScreen from "@/app/(tabs)/lists/typing-game";
import { SentenceView } from "@/components/context-game/SentenceView";
import { useListsStore } from "@/stores/lists";

beforeEach(async () => {
  await useListsStore.getState().load(await openDatabases());
});
afterEach(() => {
  closePage();
  cleanup();
});

const spoken = () => heard(document.body).join(" ");

// 犬 has a pitch accent, 猫 has none.
it("not in the typing game, until the word is typed", async () => {
  await openPage(<TypingGameScreen />, { listId: "l" });
  fireEvent.click(screen.getByText("Start"));
  await settle(200);
  expect(spoken()).toMatch(/猫/);
  expect(spoken()).toMatch(/犬/);
  expect(spoken()).not.toMatch(/[ねこいぬ]/);
  for (const [word, reading] of [
    ["猫", "ねこ"],
    ["犬", "いぬ"],
  ]) {
    // On iOS the word is one element, and its label is all that is read.
    const block = screen.getAllByLabelText(word).at(-1)!;
    expect(block.textContent).toContain(reading);
  }
});

it.each([
  [false, "食べた", /^昨日、 食べた 食 べ た 。$/],
  [true, null, /^昨日、 た べ た 食 べ た 。$/],
])("not in a sentence, until it is shown (%s)", (revealed, label, expected) => {
  render(
    <SentenceView
      sentence={
        { sentence: "昨日、食べた。", targetSurface: "食べた", targetReading: "たべた" } as never
      }
      reading="たべた"
      statuses={[]}
      revealed={revealed}
      completed={false}
      correct={false}
      showEnglish={false}
      onPressTarget={() => {}}
    />,
  );
  expect(spoken()).toMatch(expected);
  expect(document.querySelector("[aria-label]")?.getAttribute("aria-label") ?? null).toBe(label);
});
