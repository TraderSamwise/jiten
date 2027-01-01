// @vitest-environment jsdom

/** Pages that say what they do, and what they did, on the real components. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closePage,
  databases,
  openDatabases,
  openPage,
  settle,
  visited,
  type UserDb,
} from "./real-pages";
import GlossGroupScreen from "@/app/(tabs)/dictionary/gloss-group";
import { DeleteDataModal } from "@/components/DeleteDataModal";
import { GlossGroupCard } from "@/components/GlossGroupCard";
import { getEntries } from "@/db/search";

let db: UserDb;
beforeEach(async () => void (db = await openDatabases()));
afterEach(() => {
  closePage();
  vi.unstubAllGlobals();
});

describe("deleting data", () => {
  const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "Delete" });
  const lists = () => db.getAllAsync("SELECT 1 FROM lists WHERE deleted_at IS NULL");

  it("begins with nothing chosen, and says so once it is done", async () => {
    const alert = vi.fn();
    vi.stubGlobal("alert", alert);
    vi.stubGlobal("confirm", () => true);
    const onClose = vi.fn();
    await openPage(<DeleteDataModal visible onClose={onClose} />);
    const chosen = () =>
      screen.getAllByRole("switch").filter((each) => (each as HTMLInputElement).checked).length;
    expect([chosen(), button().disabled]).toEqual([0, true]);
    expect(await lists()).not.toEqual([]);

    fireEvent.click(screen.getByRole("switch", { name: "Study Lists" }));
    fireEvent.click(button());
    await settle();
    expect(await lists()).toEqual([]);
    expect(onClose).toHaveBeenCalledOnce();
    expect(alert).toHaveBeenCalledWith(expect.stringMatching(/^Deleted/));
    // The dialog stays there, and opens with nothing chosen again.
    expect(chosen()).toBe(0);
  });
});

describe("the words of one meaning", () => {
  it("are named in the address, and read from it", async () => {
    const entries = await getEntries(databases().dictDb, [2, 1]);
    expect(entries).toHaveLength(2);
    await openPage(<GlossGroupCard group={{ gloss: "to eat", entries }} />);
    fireEvent.click(screen.getByRole("button", { name: /to eat/ }));
    expect(visited()).toEqual([
      { pathname: "/dictionary/gloss-group", params: { gloss: "to eat", ids: "2,1" } },
    ]);
    closePage();

    await openDatabases();
    await databases().dictDb.getAllAsync(
      "UPDATE senses SET misc = 'uk, sl' WHERE entry_id = 2 RETURNING id",
    );
    await openPage(<GlossGroupScreen />, { gloss: "to eat", ids: "2,1,2" });
    expect(screen.getByText("to eat")).toBeTruthy();
    const words = entries.map(({ kanji }) => kanji[0].text);
    for (const word of words) expect(screen.getByText(word)).toBeTruthy();
    expect(document.body.textContent!.match(/\(slang\)/g)).toHaveLength(1);
  });

  it("are not there for an address without any", async () => {
    await openPage(<GlossGroupScreen />, { gloss: "to eat" });
    expect(screen.getByText("No words found")).toBeTruthy();
  });
});
