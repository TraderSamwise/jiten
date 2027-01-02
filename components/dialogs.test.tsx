// @vitest-environment jsdom

/**
 * What every dialog has to offer to a keyboard and a screen reader. The dialogs and
 * react-native-web are the real ones. A `Pressable` of react-native-web has a tabindex where that
 * of React Native is an accessibility element, whose insides VoiceOver does not offer.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Dimensions } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import type { WordList } from "@/db/types";
import { createTestDb } from "@/test/test-db";

const h = vi.hoisted(() => {
  // jsdom lacks it, and React would then wait for the event under an old name.
  window.AnimationEvent ??= Event as unknown as typeof AnimationEvent;
  return { userDb: null as WrappedUserDb | null, pushed: [] as string[] };
});

vi.stubGlobal("React", React);
vi.stubGlobal("__DEV__", false);
vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("react-native")),
  ...(await vi.importActual<object>("react-native-web")),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: (to: string) => h.pushed.push(to) }),
}));
vi.mock("@/lib/icons", () => {
  const Icon = () => null;
  return { X: Icon, Check: Icon, Trash2: Icon, Plus: Icon, FolderOpen: Icon, ChevronRight: Icon };
});
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ isSignedIn: true, userId: "ann" }),
  useIsSignedOut: () => false,
}));
vi.mock("@/lib/voice-recognition", () => ({
  isVoiceRecognitionAvailable: () => true,
  requestVoicePermissions: async () => true,
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.userDb }));
vi.mock("@/db/sync-provider", () => ({
  useSync: () => ({ markDirty() {}, replaceWithCloud: () => new Promise(() => {}) }),
}));

import { AiConsentDialog } from "@/components/AiConsent";
import { BookmarkPopover } from "@/components/BookmarkPopover";
import { DeleteAccountModal } from "@/components/DeleteAccountModal";
import { DeleteDataModal } from "@/components/DeleteDataModal";
import { ExportListModal } from "@/components/ExportListModal";
import { FlashcardSettingsModal } from "@/components/FlashcardSettingsModal";
import { FuriganaPinSheet } from "@/components/FuriganaPinSheet";
import { GamesModal } from "@/components/GamesModal";
import { HardSyncModal } from "@/components/HardSyncModal";
import { SmartReviewModal } from "@/components/SmartReviewModal";
import { StudyStatisticsModal } from "@/components/StudyStatisticsModal";
import { SyncChoiceModal } from "@/components/SyncChoiceModal";
import type { OwnerCheck } from "@/lib/delete-account";
import { REFRESH_QUESTION } from "@/lib/sync-choice";

const LIST = {
  id: "list",
  name: "Verbs",
  flashcardMode: "simple_srs",
  frontFaces: ["kanji"],
  backFaces: ["english"],
} as WordList;

const OWNER: OwnerCheck = {
  ways: ["password"],
  email: "",
  sendCode: async () => {},
  prove: async () => {},
};

const onClose = vi.fn();
const onChoice = vi.fn();
const always = { visible: true, onClose };

interface Case {
  name: string;
  dialog: React.ReactElement;
  /** The buttons that stay in view whatever the height of the window, in order. */
  actions: string[];
  /** The first sync has to be answered. */
  isClosable?: false;
  /** Placed by itself, and not in the middle of the window. */
  isCentred?: false;
}
const CASES: Case[] = [
  {
    name: "Use AI features?",
    dialog: <AiConsentDialog {...always} onAllow={() => {}} />,
    actions: ["Not now", "Allow"],
  },
  {
    name: "Unsaved Local Changes",
    dialog: <SyncChoiceModal visible onChoice={onChoice} {...REFRESH_QUESTION} />,
    actions: ["Merge", "Use Cloud Data"],
    isClosable: false,
  },
  {
    name: "Flashcard Settings",
    dialog: <FlashcardSettingsModal {...always} listId="list" list={LIST} />,
    actions: ["Cancel", "Save"],
  },
  {
    name: "Delete Data",
    dialog: <DeleteDataModal {...always} />,
    actions: ["Cancel", "Delete"],
  },
  {
    name: "Delete Account",
    dialog: (
      <DeleteAccountModal
        {...always}
        accountDeletion={{
          check: async () => {},
          run: async () => {},
          askOwner: async () => OWNER,
        }}
      />
    ),
    actions: ["Cancel", "Delete Account"],
  },
  {
    name: "Export List",
    dialog: <ExportListModal {...always} listId="list" listName="Verbs" />,
    actions: ["Cancel", "Export"],
  },
  { name: "Games", dialog: <GamesModal {...always} listId="list" />, actions: [] },
  { name: "Hard Sync", dialog: <HardSyncModal {...always} />, actions: ["Cancel", "Hard Sync"] },
  {
    name: "Smart Review",
    dialog: <SmartReviewModal {...always} sourceList={LIST} />,
    actions: ["Cancel", "Start"],
  },
  {
    name: "Study Statistics",
    dialog: (
      <StudyStatisticsModal
        {...always}
        listId="list"
        flashcardMode="simple_srs"
        onClearStatistics={() => {}}
      />
    ),
    actions: ["Close", "Reset Progress"],
  },
  {
    name: "Reading for this book",
    dialog: (
      <FuriganaPinSheet
        {...always}
        run="杏子"
        candidates={[{ reading: "あんず", source: "word", kind: "word", label: "apricot" }]}
        loading={false}
        pinnedReading={null}
        onChoose={() => {}}
        onRemove={() => {}}
      />
    ),
    actions: [],
    isCentred: false,
  },
  {
    name: "Add to list",
    dialog: <BookmarkPopover {...always} entryId={7} />,
    actions: [],
    isCentred: false,
  },
];

const CONTROL = '[tabindex], [role="button"], button, input';
/** What react-native-web puts before and after a dialog, to keep the focus in it. */
const EDGES = '[role="presentation"][tabindex="0"]';
const background = () => screen.getByTestId("dialog-background");
const controls = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll<HTMLElement>(CONTROL)].filter((el) => el !== background());
/** Everything between an element and its dialog. */
function around(el: Element, dialog: Element) {
  const found: Element[] = [];
  for (let up = el.parentElement; up && up !== dialog; up = up.parentElement) found.push(up);
  return found;
}
const scrolls = (el: Element) => getComputedStyle(el).overflowY === "auto";

/** Opens a dialog, up to the end of its animation, when react-native-web hands it the focus. */
async function open(dialog: React.ReactElement) {
  render(dialog);
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
  const modal = document.querySelector('[aria-modal="true"]')!;
  for (let el = modal.parentElement; el && el !== document.body; el = el.parentElement)
    fireEvent.animationEnd(el);
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}
/** Chrome lets what scrolls take the focus, once its content is taller than itself. */
function focusLikeChrome() {
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
    if (scrolls(this)) this.tabIndex = -1;
    focus.call(this);
  });
}
/** What Enter does to the element with the focus. */
function pressEnter() {
  const el = document.activeElement!;
  fireEvent.keyDown(el, { key: "Enter" });
  fireEvent.keyUp(el, { key: "Enter" });
}

let db: ReturnType<typeof createTestDb>;
beforeEach(() => {
  db = createTestDb();
  h.userDb = db;
  h.pushed = [];
  onClose.mockClear();
  onChoice.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  db.close();
});

describe.each(CASES)("$name", ({ name, dialog, actions, isClosable, isCentred }) => {
  const closes = isClosable === false ? 0 : 1;

  it("has a name", async () => {
    expect((await open(dialog)).getAttribute("aria-label")).toBe(name);
  });

  it("has only buttons and fields with a name", async () => {
    const shown = await open(dialog);
    const pressable = [...shown.querySelectorAll('button, input, [tabindex="0"]')];
    const nameless = pressable.filter((el) => {
      const text = el.getAttribute("aria-label") ?? (el.matches("input") ? "" : el.textContent);
      return !el.matches("button, input") || !/\p{L}{2}|\p{Lo}|\d/u.test(text ?? "");
    });
    expect(nameless.map((el) => el.outerHTML)).toEqual([]);
  });

  it("has nothing pressable around its controls", async () => {
    const shown = await open(dialog);
    const all = [...shown.querySelectorAll(CONTROL)];
    expect(all.length).toBeGreaterThan(1);
    for (const el of all)
      expect(around(el, shown).filter((outer) => outer.matches(CONTROL))).toEqual([]);
  });

  it("does not start at its background, and Enter does not close it", async () => {
    const shown = await open(dialog);
    const first = document.activeElement!;
    expect(shown.contains(first)).toBe(true);
    // Around its controls, or behind them.
    expect(controls(shown).some((el) => el !== first && first.contains(el))).toBe(false);
    pressEnter();
    expect(onClose).not.toHaveBeenCalled();
    expect(onChoice).not.toHaveBeenCalled();
  });

  it("closes at its background as before, and not at its content", async () => {
    const shown = await open(dialog);
    expect(background().childElementCount).toBe(0);
    for (const el of around(controls(shown).at(-1)!, shown)) fireEvent.click(el);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(background());
    expect(onClose).toHaveBeenCalledTimes(closes);
    expect(onChoice).not.toHaveBeenCalled();
  });

  it("closes with Escape as before", async () => {
    await open(dialog);
    fireEvent.keyUp(document.activeElement!, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(closes);
  });

  it("offers its background only where nothing else closes it", async () => {
    const shown = await open(dialog);
    const isOffered = name === "Games" || name === "Add to list";
    expect(background().getAttribute("aria-label")).toBe(isOffered ? "Close" : null);
    expect(background().getAttribute("aria-hidden")).toBe(isOffered || !closes ? null : "true");
    // Tab past either end comes to what react-native-web can focus, a tabindex of -1 included.
    const [start, end] = [...document.querySelectorAll<HTMLElement>(EDGES)];
    for (const edge of [start, end]) {
      act(() => edge.focus());
      expect(shown.contains(document.activeElement)).toBe(true);
      if (!isOffered) expect(document.activeElement).not.toBe(background());
    }
  });

  if (name === "Add to list") return; // It has no title.
  it("starts at its title where the part that scrolls can take the focus", async () => {
    focusLikeChrome();
    const shown = await open(dialog);
    const title = shown.querySelector("h1")!;
    expect(document.activeElement).toBe(title.parentElement);
    // And once more with Tab at the last control.
    act(() => controls(shown).at(-1)!.focus());
    act(() => [...document.querySelectorAll<HTMLElement>(EDGES)].at(-1)!.focus());
    expect(document.activeElement).toBe(title.parentElement);
  });

  if (isCentred === false) return;
  it("scrolls its content, and neither its title nor the buttons below", async () => {
    const shown = await open(dialog);
    const fixed = controls(shown).filter((el) => !around(el, shown).some(scrolls));
    expect(fixed.map((el) => el.textContent)).toEqual([name, ...actions]);
  });
});

it("opens a game once, and offers them all when it is opened again", async () => {
  function List() {
    const [visible, setVisible] = React.useState(true);
    return (
      <>
        <button onClick={() => setVisible(true)}>Open again</button>
        <GamesModal visible={visible} onClose={() => setVisible(false)} listId="list" />
      </>
    );
  }
  await open(<List />);
  const typing = () => screen.getByText("Typing Game").closest('[role="button"], [tabindex]')!;
  const off = () => document.querySelectorAll('[aria-disabled="true"]').length;
  fireEvent.click(typing());
  // It fades out from here on. That it has gone is never told, as on Android.
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 150))));
  fireEvent.click(typing());
  expect(off()).toBe(4);
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 150))));
  expect(h.pushed).toEqual(["/lists/typing-game?listId=list"]);
  fireEvent.click(screen.getByText("Open again"));
  expect(off()).toBe(0);
});

it("scrolls the lists of the bookmark menu, and not the button that adds one", async () => {
  for (let i = 0; i < 30; i++)
    await db.runAsync(
      `INSERT INTO lists (id, name, created_at, updated_at, configured) VALUES (?, ?, '', '', 1)`,
      [`list${i}`, `List ${i}`],
    );
  focusLikeChrome();
  // The window of jsdom has no height, so no room for a menu.
  const phone = { width: 375, height: 667, scale: 1, fontScale: 1 };
  vi.spyOn(Dimensions, "get").mockReturnValue(phone);
  const shown = await open(<BookmarkPopover {...always} entryId={7} />);
  expect(document.activeElement!.textContent).toBe("New List...");
  const last = await screen.findByText("List 29");
  const scroller = around(last, shown).find(scrolls)!;
  expect(scroller.contains(screen.getByText("New List..."))).toBe(false);
  const menu = around(scroller, shown).find((el) => (el as HTMLElement).style.maxHeight);
  expect(menu).toBeTruthy();
});

describe("says what is chosen", () => {
  const chosen = () =>
    [...document.querySelectorAll('[aria-pressed="true"]')].map((el) => el.textContent);

  it("of the lists that a word is in, and names the field for a new one", async () => {
    for (const id of ["in", "out"])
      await db.runAsync(
        `INSERT INTO lists (id, name, created_at, updated_at, configured) VALUES (?, ?, '', '', 1)`,
        [id, `List ${id}`],
      );
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES ('e', 'in', 7, '')`,
    );
    await open(<BookmarkPopover {...always} entryId={7} />);
    await screen.findByText("List in");
    await vi.waitFor(() => expect(chosen()).toEqual(["List in"]));
    fireEvent.click(screen.getByText("New List..."));
    expect(screen.getByRole("textbox", { name: "List name" })).toBeTruthy();
  });

  it("of an export with progress", async () => {
    await open(<ExportListModal {...always} listId="list" listName="Verbs" />);
    const [before] = chosen();
    fireEvent.click(screen.getByRole("button", { name: before === "Yes" ? "No" : "Yes" }));
    expect(chosen()).toEqual([before === "Yes" ? "No" : "Yes"]);
  });

  it("of the readings of a word in a book", async () => {
    const sheet = CASES.find(({ name }) => name === "Reading for this book")!.dialog;
    await open(
      React.cloneElement(sheet as React.ReactElement<{ pinnedReading: string }>, {
        pinnedReading: "",
      }),
    );
    expect(chosen()).toEqual(["No furigana"]);
  });
});

it("lets go of the background of Games while a game opens, but not of Escape", async () => {
  await open(<GamesModal {...always} listId="list" />);
  fireEvent.click(screen.getByText("Typing Game"));
  fireEvent.click(background());
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyUp(document.activeElement!, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 150))));
  expect(h.pushed).toEqual(["/lists/typing-game?listId=list"]);
});
