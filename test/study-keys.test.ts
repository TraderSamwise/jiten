/**
 * The keys of the study page in the web build: its real page among the tabs, a kanji's page and
 * the dictionary, with the real buttons, fields and dialogs of react-native-web, and the real
 * gestures, which listen to keys too.
 */
import { JSDOM, VirtualConsole } from "jsdom";
import { afterAll, describe, expect, it } from "vitest";
import { heard, isInvisible } from "./heard";
import { createTestDb } from "./test-db";
import { bundleWeb, STUBS, WebApp } from "./web-app";

const ENTRY = `
import { createRoot } from "react-dom/client";
import { ExpoRoot } from "expo-router/build/ExpoRoot";
import { Stack, router } from "expo-router";
import * as Tabs from "@/app/(tabs)/_layout";
import * as Dictionary from "@/app/(tabs)/dictionary/_layout";
import * as DictionaryStart from "@/app/(tabs)/dictionary/index";
import * as Lists from "@/app/(tabs)/lists/_layout";
import * as Study from "@/app/(tabs)/lists/study";
import * as Kanji from "@/app/(tabs)/lists/kanji/[literal]";
import { useFlagsStore } from "@/stores/flags";

window.router = router;
// The cloze is the course's.
useFlagsStore.setState({ account: ["rtk"] });
const Empty = { default: () => <main>Empty</main> };
const modules = {
  "./_layout.tsx": { default: Stack, unstable_settings: { initialRouteName: "(tabs)" } },
  "./(tabs)/_layout.tsx": Tabs,
  "./(tabs)/dictionary/_layout.tsx": Dictionary,
  "./(tabs)/dictionary/index.tsx": DictionaryStart,
  "./(tabs)/lists/_layout.tsx": Lists,
  "./(tabs)/lists/index.tsx": Empty,
  "./(tabs)/lists/study.tsx": Study,
  "./(tabs)/lists/kanji/[literal].tsx": Kanji,
  "./(tabs)/learn.tsx": Empty,
  "./(tabs)/reader.tsx": Empty,
  "./(tabs)/settings.tsx": Empty,
};
const context = Object.assign((id) => modules[id], {
  keys: () => Object.keys(modules),
  resolve: (id) => id,
  id: "0",
});
createRoot(document.getElementById("root")).render(<ExpoRoot context={context} />);
`;

const {
  "@/components/ui/button": _button,
  "@/components/ui/input": _input,
  "@/components/ui/text": _text,
  "@clerk/clerk-expo": _clerk,
  ...SURROUNDINGS
} = STUBS;

/** Of a module that has `own`, and whatever else is imported from it. */
const withAny = (own: string, other: string) => `
  module.exports = Object.create(new Proxy(${own}, { get: (own, name) => own[name] ?? ${other} }));`;

/** What the queries that no test is about find: an empty list, or an object with two of them. */
const NOTHING = "(async () => Object.assign([], { words: [], kanji: [], total: 0 }))";

const REAL_PAGES: Record<string, string> = {
  ...SURROUNDINGS,
  "react-native": `
    export * from "react-native-web";
    export const ActionSheetIOS = {};`,
  "@/db/provider": `
    const databases = { dictDb: {}, isReady: true, backgroundStatus: [], downloadStatus: {} };
    export const useDatabase = () => databases;`,
  "@/db/user-provider": `export const useUserDb = () => window.userDb;`,
  "@/db/sync-provider": `
    const sync = { markDirty() {}, noteClock() {} };
    export const useSync = () => sync;`,
  "@/lib/auth": `
    const auth = { isSignedIn: false, getToken: async () => null };
    export const useAuth = () => auth;
    export const useIsSignedOut = () => true;`,
  "@/lib/audio": `export const playEntryAudio = () => {};`,
  "@/lib/voice-recognition": `
    export const useVoiceRecognition = () => ({ isListening: false });
    export const requestVoicePermissions = async () => true;
    export const isVoiceRecognitionAvailable = () => true;`,
  "@/db/search": `
    const word = (id) => ({
      id, common: true, jlptLevel: null, pitchAccents: [],
      kanji: [{ text: window.spelling[id] ?? "word" + id, common: true, tags: [] }],
      kana: [{ text: "ね", romaji: null, common: true, tags: [] }],
      senses: [{ partOfSpeech: [], glosses: [{ lang: "eng", text: "meaning" + id }] }],
    });
    const getEntries = async (_, ids) => ids.map(word);
    const searchDictionary = async () => ({ japanese: [], english: [] });
    ${withAny("{ getEntries, searchDictionary }", NOTHING)}`,
  "@/db/kanji-search": `
    const kanji = {
      literal: "水", meanings: [], readingsOn: [], readingsKun: [], nanori: [],
    };
    const getSimilarKanjiAsync = async (_, literal) =>
      literal === "待" ? [{ literal: "持", score: 0.9, rank: 1 }] : [];
    const getKanjiBatchAsync = async (_, literals) =>
      literals.map((literal) => ({ ...kanji, literal }));
    ${withAny("{ getKanjiAsync: async () => kanji, getSimilarKanjiAsync, getKanjiBatchAsync }", NOTHING)}`,
  // Shown as their names, for the test to find.
  "@/lib/icons": withAny("{}", "(own[name] = () => <i>{name}</i>)"),
  "react-native-reanimated": `
    import { useRef } from "react";
    import { View } from "react-native";
    const still = (value) => value;
    export default { View };
    export const useSharedValue = (value) => useRef({ value }).current;
    export const useAnimatedStyle = (style) => style();
    export const interpolate = () => 0;
    export const Easing = { inOut: still, out: still, in: still };
    export { still as withTiming, still as withRepeat, still as withSequence, still as runOnJS };
    export { still as cancelAnimation };
    export const useEvent = () => null;`,
  "@shopify/flash-list": `export const FlashList = () => null;`,
};

let bundled: ReturnType<typeof bundleWeb> | null = null;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class StudyApp extends WebApp {
  private constructor(
    dom: JSDOM,
    readonly db: ReturnType<typeof createTestDb>,
  ) {
    super(dom);
  }

  static async study(
    mode: string,
    change: string | string[] = [],
    spelling: Record<number, string> = {},
  ) {
    const script = await (bundled ??= bundleWeb(ENTRY, REAL_PAGES));
    const db = createTestDb();
    await db.runAsync(
      `INSERT INTO lists (id, name, flashcard_mode, configured, created_at, updated_at)
       VALUES ('L', 'List', ?, 1, '', '')`,
      [mode],
    );
    const ago = new Date(Date.now() - 3 * 86_400_000).toISOString();
    for (const id of [1, 2, 3]) {
      await db.runAsync(
        `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
         VALUES (?, 'L', ?, '', ?, '')`,
        [`e${id}`, id, id],
      );
      await db.runAsync(
        `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
           scheduled_days, reps, lapses, state, last_review, created_at, updated_at)
         VALUES (?, ?, 'L', ?, 5, 5, 0, 3, 5, 0, ?, ?, ?, '')`,
        [`c${id}`, id, ago, mode === "srs" ? 2 : 0, ago, `${ago}${id}`],
      );
    }
    for (const sql of [change].flat()) await db.runAsync(sql);

    const virtualConsole = new VirtualConsole();
    virtualConsole.on("jsdomError", (err) => console.error(err));
    const dom = new JSDOM(`<div id="root"></div>`, {
      url: "https://jiten.test/lists",
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole,
    });
    Object.assign(dom.window, {
      alert() {},
      userDb: db,
      spelling,
      setImmediate: (run: () => void) => setTimeout(run),
    });
    // Of which jsdom has none.
    Object.assign(dom.window.Element.prototype, {
      setPointerCapture() {},
      releasePointerCapture() {},
      hasPointerCapture: () => true,
    });
    script.runInContext(dom.getInternalVMContext());
    const app = new StudyApp(dom, db);
    await app.settle();
    await app.go("/lists/study?listId=L");
    return app;
  }

  private get document() {
    return this.dom.window.document;
  }

  /** Until the page is still, and a card in view long enough not to take a tap for a stray one. */
  protected async settle() {
    await super.settle();
    // jsdom runs no animation, and a dialog waits for the end of its own.
    const { Event } = this.dom.window;
    for (const dialog of this.document.querySelectorAll("body > div:not(#root) > div"))
      for (const end of ["animationend", "webkitAnimationEnd"])
        dialog.dispatchEvent(new Event(end, { bubbles: true }));
    await wait(320);
  }

  async go(address: string) {
    await this.follow(() => (this.dom.window as any).router.push(address));
  }

  /** The innermost with that text, in the dialog if one is open. */
  at(name: string): HTMLElement {
    const all = this.named(name).filter((each) => !each.closest("a"));
    const dialogs = all.filter((each) => each.closest("[aria-modal]"));
    const found = (dialogs.length ? dialogs : all).at(-1) ?? this.named(name).at(-1);
    if (!found) throw new Error(`No "${name}" in ${this.document.body.textContent}`);
    return found;
  }

  get focused() {
    return this.document.activeElement!.textContent;
  }

  /** What a screen reader finds on the page of the session. */
  get heard() {
    return heard(this.document.body).join(" | ");
  }

  /** The buttons with a label of their own that Tab goes to, by name. */
  get tabStops() {
    return this.visible<HTMLButtonElement>("button[aria-label]")
      .filter((each) => each.tabIndex >= 0 && !isInvisible(each))
      .map((each) => each.getAttribute("aria-label"));
  }

  field(placeholder: string) {
    return this.visible<HTMLInputElement>("input, textarea")
      .filter((each) => each.placeholder.startsWith(placeholder))
      .at(-1)!;
  }

  /** What Tab, a click or the page itself does. */
  focus(what: string | HTMLElement) {
    const target = typeof what === "string" ? this.at(what) : what;
    const control = target.closest<HTMLElement>("[tabindex='0'], input, textarea, a")!;
    control.focus();
    expect(this.document.activeElement).toBe(control);
  }

  /** Like a browser's, which moves the focus unless the page forbids it, and jsdom's does not. */
  async click(what: string | HTMLElement) {
    const { MouseEvent, PointerEvent, getComputedStyle } = this.dom.window;
    let target = typeof what === "string" ? this.at(what) : what;
    while (getComputedStyle(target).pointerEvents === "none") target = target.parentElement!;
    const init = { bubbles: true, cancelable: true, detail: 1 };
    const pointer = { ...init, pointerId: 1, pointerType: "mouse", button: 0 };
    target.dispatchEvent(new PointerEvent("pointerdown", pointer));
    if (target.dispatchEvent(new MouseEvent("mousedown", init))) {
      const control = target.closest<HTMLElement>("[tabindex], input, textarea, a");
      if (control) control.focus();
      else (this.document.activeElement as HTMLElement).blur();
    }
    target.dispatchEvent(new PointerEvent("pointerup", pointer));
    // A browser lets the page draw in between.
    await wait(0);
    target.dispatchEvent(new MouseEvent("mouseup", init));
    target.dispatchEvent(new MouseEvent("click", init));
    await this.settle();
  }

  /** On what has the focus. Writes into a field, unless the page takes the key for itself. */
  async key(key: string, init: KeyboardEventInit = {}) {
    const { KeyboardEvent } = this.dom.window;
    const all = { key, bubbles: true, cancelable: true, ...init };
    const target = this.document.activeElement as HTMLInputElement;
    const isFree = target.dispatchEvent(new KeyboardEvent("keydown", all));
    if (isFree && key.length === 1 && target.matches("input, textarea") && !all.isComposing)
      this.write(target, target.value + key);
    // A browser clicks a real button at Enter going down, and at Space going up.
    const button = isFree ? target.closest("button") : null;
    if (key === "Enter") button?.click();
    // The page draws what that did before the key goes up.
    await wait(0);
    this.document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", all));
    await wait(0);
    if (key === SPACE) button?.click();
    await this.settle();
    return isFree;
  }

  /** Whether a field with that placeholder shows and is where the cursor is. */
  isInField(placeholder: string) {
    const field = this.field(placeholder);
    return !!field && !isInvisible(field) && this.document.activeElement === field;
  }

  private write(field: HTMLInputElement, text: string) {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new this.dom.window.Event("input", { bubbles: true }));
  }

  /** Keeps the statements with that text waiting, until the result is called. */
  hold(text: string) {
    const { db } = this;
    const { getAllAsync, runAsync } = db;
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    const waits = async (sql: string) => {
      if (sql.includes(text)) await held;
    };
    db.getAllAsync = async (sql: string, params?: any[]) => {
      await waits(sql);
      return getAllAsync(sql, params) as any;
    };
    db.runAsync = async (sql: string, params?: any[]) => {
      await waits(sql);
      return runAsync(sql, params);
    };
    return async () => {
      letGo();
      await this.settle();
    };
  }

  /** Has the database refuse the next write of an answer. */
  refuseOnce() {
    const { runAsync } = this.db;
    this.db.runAsync = async (sql: string, params?: any[]) => {
      if (!sql.startsWith("UPDATE srs_cards")) return runAsync(sql, params);
      this.db.runAsync = runAsync;
      throw new Error("Write refused");
    };
  }

  get isDialogOpen() {
    return this.document.querySelector("[role=dialog]") !== null;
  }

  /** By a dialog that takes the clicks, which one that fades out does not. */
  get isPageCovered() {
    const { getComputedStyle } = this.dom.window;
    return [...this.document.querySelectorAll("[aria-modal=true]")].some((dialog) => {
      const { position, pointerEvents } = getComputedStyle(dialog);
      return position === "fixed" && pointerEvents !== "none";
    });
  }

  /** Its name, what has the focus, and what can be pressed around its buttons. */
  async dialog() {
    // One that comes with what the database answers can take longer than a page to be still.
    for (let i = 0; i < 10 && !this.isDialogOpen; i++) await this.settle();
    const dialog = this.document.querySelector("[role=dialog]")!;
    const around = [...dialog.querySelectorAll("[tabindex]")].filter((outer) =>
      outer.querySelector("[tabindex]"),
    );
    const focused = this.document.activeElement!.textContent;
    return { name: dialog.getAttribute("aria-label"), focused, around: around.length };
  }

  get besideDialog() {
    return this.document.querySelector<HTMLElement>("[data-testid=dialog-background]")!;
  }

  async clickBesideDialog() {
    this.besideDialog.click();
    await this.settle();
  }

  /** Clicks what closes a dialog, and 250 ms later Fail, if the page takes that click. */
  async doubleClickOverFail(name: string) {
    // Not the label that floats up from it.
    const fail = this.named("Fail").find((each) => each.matches("[tabindex]"))!;
    const closes = name === BESIDE ? this.besideDialog : this.at(name);
    // The clock of the app stands still, as a busy machine may take longer than that.
    const clock = (this.dom.window as unknown as { Date: DateConstructor }).Date;
    const { now } = clock;
    const start = now();
    clock.now = () => start;
    closes.click();
    // React sees to that click first.
    await wait(0);
    clock.now = () => start + 250;
    let clicks = 0;
    for (let turn = 0; turn < 10; turn++) {
      await wait(10);
      if (this.isPageCovered) continue;
      fail.click();
      clicks++;
    }
    clock.now = now;
    await this.settle();
    return clicks;
  }

  /** The words that were answered, with 1 for right. */
  async answers() {
    const rows = await this.db.getAllAsync<{ answer: string }>(
      "SELECT entry_id || ':' || correct AS answer FROM practice_events ORDER BY reviewed_at",
    );
    return rows.map((row) => row.answer);
  }
}

const apps: StudyApp[] = [];
afterAll(() => apps.forEach((app) => app.close()));
async function open(
  mode = "simple_srs",
  change?: string | string[],
  spelling?: Record<number, string>,
) {
  const app = await StudyApp.study(mode, change, spelling);
  apps.push(app);
  return app;
}
const SPACE = " ";
const BESIDE = "beside it";

// Side by side, as each has a window of its own and mostly waits.
describe.concurrent("a key that is not the study page's", () => {
  it("presses the button that Tab went to", async () => {
    const app = await open();
    await app.key("Enter");
    app.focus("Fail");
    await app.key("Enter");
    expect(await app.answers()).toEqual(["1:0"]);
  });

  it("stores one fail and no pass with Space on Fail", async () => {
    const app = await open();
    await app.key("Enter");
    app.focus("Fail");
    await app.key(SPACE);
    expect(await app.answers()).toEqual(["1:0"]);
  });

  it("presses Easy, not Good", async () => {
    const app = await open("srs");
    await app.key("Enter");
    app.focus("Easy");
    await app.key("Enter");
    expect(await app.db.getAllAsync("SELECT rating FROM review_logs")).toEqual([{ rating: 4 }]);
  });

  it("leaves with X", async () => {
    const app = await open();
    await app.key("Enter");
    app.focus("X");
    await app.key("Enter");
    expect([app.address, await app.answers()]).toEqual(["/lists", []]);
  });

  it("opens the menu, and what is in it", async () => {
    const app = await open();
    app.focus("Settings");
    await app.key("Enter");
    await app.key("1");
    expect(await app.answers()).toEqual([]);
    app.focus("Options");
    await app.key("Enter");
    expect(app.shows("Flashcard Settings")).toBe(true);
  });

  it.each([true, false])("goes into a field of the settings (card turned: %s)", async (turned) => {
    const app = await open();
    if (turned) await app.key("Enter");
    await app.click("Settings");
    await app.click("Options");
    app.focus(app.field("10"));
    const before = app.field("10").value;
    await app.key("1");
    await app.key("Enter");
    expect(app.field("10").value).toBe(`${before}1`);
    expect(await app.answers()).toEqual([]);
  });

  it("goes into the search of another tab", async () => {
    const app = await open();
    await app.key("Enter");
    await app.click("Dictionary");
    app.focus(app.field("Search"));
    await app.key("2");
    expect(app.field("Search").value).toBe("2");
    await app.key("Enter");
    expect(await app.answers()).toEqual([]);
  });

  it("goes into the story on a kanji's page above", async () => {
    const app = await open();
    await app.key("Enter");
    await app.go("/lists/kanji/水");
    app.focus("Tap to add a mnemonic story...");
    await app.key("Enter");
    app.focus(app.field("Write your"));
    await app.key("3");
    expect(app.field("Write your").value).toBe("3");
    expect(await app.key("Enter")).toBe(true);
    expect(await app.answers()).toEqual([]);
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])("is an input method's (%j)", async (init) => {
    const app = await open("simple_srs", "UPDATE lists SET typing_mode = 1");
    app.focus(app.field("Type reading"));
    expect(await app.key("1", init)).toBe(true);
    expect(await app.key("Backspace", { ...init, ctrlKey: true })).toBe(true);
    expect(await app.answers()).toEqual([]);
  });

  it.each(["ctrlKey", "metaKey", "altKey"])("is a shortcut of the browser (%s)", async (held) => {
    const app = await open();
    for (const key of ["Enter", SPACE, "1", "2", "3"])
      expect(await app.key(key, { [held]: true })).toBe(true);
    expect(await app.answers()).toEqual([]);
  });

  it.each(["Enter", SPACE])("presses a button when there is nothing to study (%j)", async (key) => {
    const app = await open("simple_srs", "UPDATE srs_cards SET simple_stage = 1, simple_n = 99999");
    app.focus("Return to List");
    await app.key(key);
    expect(app.address).toBe("/lists");
  });
});

describe.concurrent("a key of the study page", () => {
  it.each(["Enter", SPACE])("turns the card, then rates it (%j)", async (key) => {
    const app = await open();
    await app.key(key);
    expect(await app.answers()).toEqual([]);
    await app.key(key);
    expect(await app.answers()).toEqual(["1:1"]);
  });

  it.each([
    ["1", "1:0"],
    ["2", "1:1"],
    ["3", "1:1"],
  ])("rates the card (%s)", async (key, answer) => {
    const app = await open();
    await app.key("Enter");
    app.focus("X");
    await app.key(key);
    expect(await app.answers()).toEqual([answer]);
  });

  it("rates a card that was turned with a click", async () => {
    const app = await open();
    await app.click("word1");
    await app.key("Enter");
    expect(await app.answers()).toEqual(["1:1"]);
  });

  it.each([
    ["Fail", "Enter", "1:0"],
    ["Fail", SPACE, "1:0"],
    ["Pass", "Enter", "1:1"],
  ])("turns the next card after a click on %s (%j)", async (button, key, answer) => {
    const app = await open();
    await app.click("word1");
    await app.click(button);
    await app.key(key);
    expect(await app.answers()).toEqual([answer]);
    await app.key(key);
    expect(await app.answers()).toEqual([answer, "2:1"]);
  });

  it.each([
    ["simple_srs", "Fail", "1:0"],
    ["add_order", "Fail", "1:0"],
    ["add_order", "Pass", "1:1"],
  ])("turns the next card after Tab and Enter (%s, %s)", async (mode, button, answer) => {
    const app = await open(mode);
    await app.key("Enter");
    app.focus(button);
    await app.key("Enter");
    await app.key("Enter");
    expect(await app.answers()).toEqual([answer]);
    await app.key("Enter");
    expect(await app.answers()).toEqual([answer, "2:1"]);
  });

  it("turns the next card after a dialog that opened while Fail was stored", async () => {
    // Words that look alike, one of which was often failed.
    const spelling = { 1: "待つ", 2: "持つ" };
    const app = await open("simple_srs", "UPDATE srs_cards SET reps = 9, lapses = 8", spelling);
    const showDialog = app.hold("SELECT entry_id FROM list_entries");
    await app.key("1");
    await app.key("Enter");
    const store = app.hold("UPDATE srs_cards SET simple_stage");
    app.focus("Fail");
    await app.key("Enter");
    await showDialog();
    expect(app.isDialogOpen).toBe(true);
    await store();
    await app.click("Dismiss");
    await app.key("Enter");
    expect([app.isDialogOpen, await app.answers()]).toEqual([false, ["1:0", "2:0"]]);
  });

  it("stores a fail with Enter once more, after the first was refused", async () => {
    const app = await open();
    await app.key("Enter");
    app.focus("Fail");
    app.refuseOnce();
    await app.key("Enter");
    expect(await app.answers()).toEqual([]);
    await app.key("Enter");
    expect(await app.answers()).toEqual(["1:0"]);
  });

  it("leaves the search of another tab the focus when an answer is stored late", async () => {
    const app = await open();
    await app.key("Enter");
    const store = app.hold("UPDATE srs_cards SET simple_stage");
    await app.key("1");
    await app.click("Dictionary");
    const search = app.field("Search");
    app.focus(search);
    await store();
    await app.key("2");
    expect([search.value, await app.answers()]).toEqual(["2", ["1:0"]]);
  });

  it("does nothing more while it is held", async () => {
    const app = await open();
    await app.key("Enter", { repeat: true });
    await app.key("Enter");
    for (const key of ["Enter", SPACE, "1", "2", "3"]) await app.key(key, { repeat: true });
    expect(await app.answers()).toEqual([]);
  });

  it("rates after a click on the flag", async () => {
    const app = await open();
    await app.key("Enter");
    await app.click("Flag");
    await app.key("Enter");
    expect(await app.answers()).toEqual(["1:1"]);
  });

  it("neither rates nor leaves what is looked back at", async () => {
    const app = await open();
    for (let i = 0; i < 4; i++) await app.key("Enter");
    await app.click("ChevronLeft");
    for (const key of ["Enter", SPACE, "1", "2", "3"]) await app.key(key);
    expect(app.shows("← 1 back")).toBe(true);
    await app.click("ChevronRight");
    await app.key("Enter");
    expect(await app.answers()).toEqual(["1:1", "2:1"]);
    await app.key("Enter");
    expect(await app.answers()).toEqual(["1:1", "2:1", "3:1"]);
  });

  it.each([["Cancel"], ["Options", "Cancel"]])(
    "turns the card after the menu (%s)",
    async (...at) => {
      const app = await open();
      await app.click("Settings");
      for (const button of at) await app.click(button);
      expect(app.isDialogOpen).toBe(false);
      await app.key("Enter");
      await app.key("Enter");
      expect(await app.answers()).toEqual(["1:1"]);
    },
  );

  it("turns the first card after the settings load the cards anew, not while they do", async () => {
    const app = await open();
    await app.key("Enter");
    await app.click("Settings");
    await app.click("Options");
    await app.click("Sequential");
    const letGo = app.hold("SELECT id, entry_id, kanji_literal");
    await app.click("Save");
    expect([app.isDialogOpen, app.shows("Loading study session...")]).toEqual([false, true]);
    await app.key("Enter");
    await app.key("2");
    await letGo();
    expect(app.shows("Loading study session...")).toBe(false);
    await app.key("Enter");
    expect(await app.answers()).toEqual([]);
    await app.key("Enter");
    expect(await app.answers()).toHaveLength(1);
  });

  it("does nothing once X was clicked", async () => {
    const app = await open();
    await app.key("Enter");
    app.at("X").click();
    // Before the page leaves, which it does 100 ms later.
    await wait(10);
    await app.key("Enter");
    expect([app.address, await app.answers()]).toEqual(["/lists", []]);
  });

  it("turns the card after a click on the tab of the page", async () => {
    const app = await open();
    await app.click("Dictionary");
    await app.click("Lists");
    await app.key("Enter");
    await app.key("Enter");
    expect([app.address, await app.answers()]).toEqual(["/lists/study?listId=L", ["1:1"]]);
  });

  it("goes on in typing mode: shows the reading, gives up, rates", async () => {
    const app = await open("simple_srs", "UPDATE lists SET typing_mode = 1");
    app.focus(app.field("Type reading"));
    await app.key("Enter");
    expect(app.field("Type reading")).toBeDefined();
    await app.key("Enter");
    expect(await app.answers()).toEqual([]);
    await app.key("Enter");
    expect(await app.answers()).toEqual(["1:0"]);
  });
});

describe.concurrent("the card for a screen reader and Tab", () => {
  it.each(["simple_srs", "srs", "add_order"])(
    "keeps its answer until turned (%s)",
    async (mode) => {
      const app = await open(mode);
      expect(app.heard).toContain("word1");
      expect(app.heard).not.toMatch(/meaning|word[23]/);
      await app.click("word1");
      expect(app.heard).toContain("meaning1");
      expect(app.heard).not.toMatch(/meaning[23]|word[23]/);
      await app.key("2");
      expect(app.heard).toContain("word2");
      expect(app.heard).not.toMatch(/meaning|word[13]/);
    },
  );

  it("keeps the reading that is to be typed", async () => {
    const app = await open("simple_srs", "UPDATE lists SET typing_mode = 1");
    expect(app.heard).toContain("w | o | r | d | 1");
    expect(app.heard).not.toContain("ね");
    app.focus(app.field("Type reading"));
    await app.key("Enter");
    expect(app.heard).toContain("ね");
  });

  it("has buttons with names, as has the page around it, and none in the cards beside it", async () => {
    const app = await open();
    const page = (turn: string) => [
      ...["Close", "Study menu"],
      ...["Flag for review", "Details", turn],
      ...["Fail", "Pass"],
    ];
    expect(app.tabStops).toEqual(page("Show answer"));
    await app.key("Enter");
    expect(app.tabStops).toEqual(page("Show question"));
    await app.key("Enter");
    expect(app.tabStops).toEqual([...page("Show answer"), "Previous card"]);
  });

  it("shows only the reading at the first Enter in the field, not the answer", async () => {
    const app = await open("simple_srs", "UPDATE lists SET typing_mode = 1");
    app.focus(app.field("Type reading"));
    await app.key("Enter");
    expect(app.heard).toContain("ね");
    expect(app.heard).not.toContain("meaning1");
  });

  it.each(["Enter", SPACE])(
    "turns with its button there and back, and stores nothing (%j)",
    async (key) => {
      const app = await open();
      app.focus("Show answer");
      await app.key(key);
      expect(app.heard).toContain("meaning1");
      app.focus("Show question");
      await app.key(key);
      expect(app.heard).not.toContain("meaning1");
      expect(await app.answers()).toEqual([]);
    },
  );

  it("does not turn again and again while Enter is held on its button", async () => {
    const app = await open();
    app.focus("Show answer");
    await app.key("Enter");
    for (let i = 0; i < 3; i++) await app.key("Enter", { repeat: true });
    expect(app.heard).toContain("meaning1");
    expect(await app.answers()).toEqual([]);
  });

  it("is rated by 1 after its button, and Enter turns the next one", async () => {
    const app = await open();
    app.focus("Show answer");
    await app.key("Enter");
    await app.key("1");
    await app.key("Enter");
    expect(app.heard).toContain("meaning2");
    expect(await app.answers()).toEqual(["1:0"]);
  });

  it("leaves no focus after a click, so that the next Enter rates once", async () => {
    const app = await open();
    await app.click("Show answer");
    expect(app.heard).toContain("meaning1");
    await app.key("Enter");
    expect(await app.answers()).toEqual(["1:1"]);
    expect(app.heard).not.toContain("meaning");
  });

  it("is flagged with its button, which says so, and is not turned", async () => {
    const app = await open();
    const flag = () => app.at("Flag for review").getAttribute("aria-pressed");
    const flags = () => app.db.getAllAsync("SELECT entry_id FROM review_marks");
    expect(flag()).toBe("false");
    app.focus("Flag for review");
    await app.key(SPACE);
    expect([flag(), await flags()]).toEqual(["true", [{ entry_id: 1 }]]);
    await app.key("Enter");
    expect(flag()).toBe("false");
    expect(app.heard).not.toContain("meaning");
    expect(await app.answers()).toEqual([]);
  });

  it("opens the word with its button", async () => {
    const app = await open();
    app.focus("Details");
    await app.key("Enter");
    expect(app.address).toContain("/lists/word/1");
  });
});

const TYPING = "UPDATE lists SET typing_mode = 1";
/** The first card is a kanji, with a story that lacks its keyword. */
const CLOZE = [
  "UPDATE lists SET mnemonic_cloze = 1",
  ...["list_entries", "srs_cards"].map(
    (table) => `UPDATE ${table} SET entry_id = 0, kanji_literal = '水' WHERE entry_id = 1`,
  ),
  `INSERT INTO user_kanji_notes (literal, mnemonic, keyword, updated_at)
   VALUES ('水', 'Cold water runs.', 'water', '')`,
];
const READING = "Type reading";
const KEYWORD = "the missing keyword";

describe.concurrent("a click on a card with a field", () => {
  it.each([
    [READING, TYPING],
    [KEYWORD, CLOZE],
  ])("puts the cursor into the field, and does not turn the card (%s)", async (name, change) => {
    const app = await open("simple_srs", change);
    app.field(name).blur();
    await app.click(app.field(name));
    expect(app.isInField(name)).toBe(true);
    // Once more, now that the cursor is there.
    await app.click(app.field(name));
    expect(app.isInField(name)).toBe(true);
  });

  it("does the same on the word above the reading", async () => {
    const app = await open("simple_srs", TYPING);
    app.field(READING).blur();
    await app.click("o");
    expect(app.isInField(READING)).toBe(true);
  });

  it("turns it beside them", async () => {
    const app = await open("simple_srs", TYPING);
    await app.click("Show answer");
    expect(app.heard).toContain("meaning1");
  });

  it.each([
    ["water", "Check", "0:1"],
    ["fire", "Check", "0:0"],
    ["", "Give up", "0:0"],
  ])("answers the story with its buttons (%j, %s)", async (typed, button, answer) => {
    const app = await open("simple_srs", CLOZE);
    app.focus(app.field(KEYWORD));
    for (const letter of typed) await app.key(letter);
    await app.click(button);
    expect(app.field(KEYWORD)).toBeUndefined();
    // Told once, with the kanji that the story was about, and gone with the card.
    const told = answer.endsWith(":1") ? "Right. 水, water." : "Wrong. The answer is 水, water.";
    const heardAtOnce = () => app.heard.replaceAll(" | ", "");
    expect(heardAtOnce().split(told)).toHaveLength(2);
    await app.key("Enter");
    expect(heardAtOnce()).not.toContain(told);
    expect(await app.answers()).toEqual([answer]);
  });

  it("does nothing on Check while nothing is typed", async () => {
    const app = await open("simple_srs", CLOZE);
    await app.click("Check");
    expect(app.field(KEYWORD)).toBeDefined();
  });
});

describe("the dialogs of the study page", () => {
  it("leave the cursor in the field that Typing in the options brings", async () => {
    const app = await open();
    await app.click("Settings");
    await app.click("Options");
    await app.click("Typing");
    await app.click("Save");
    expect([app.isDialogOpen, app.isInField(READING)]).toEqual([false, true]);
  });

  it("give the focus back after Cancel, also when the last save loaded the cards anew", async () => {
    const app = await open("simple_srs", TYPING);
    await app.click("Settings");
    await app.click("Options");
    await app.click("Sequential");
    const letGo = app.hold("SELECT id, entry_id, kanji_literal");
    await app.click("Save");
    expect(app.shows("Loading study session...")).toBe(true);
    await letGo();
    expect(app.isInField(READING)).toBe(true);
    app.focus("Settings");
    await app.key("Enter");
    app.focus("Options");
    await app.key("Enter");
    await app.key("Escape");
    expect([app.isDialogOpen, app.focused]).toEqual([false, "Settings"]);
  });

  it.each(["Options", "Statistics"])("give the focus back to the gear (%s)", async (entry) => {
    const app = await open();
    app.focus("Settings");
    await app.key("Enter");
    app.focus(entry);
    await app.key("Enter");
    expect((await app.dialog()).name).not.toBe("Study menu");
    await app.key("Escape");
    expect([app.isDialogOpen, app.focused]).toEqual([false, "Settings"]);
  });

  it("opens no menu over the dialog with Enter once more", async () => {
    const app = await open();
    app.focus("Settings");
    await app.key("Enter");
    app.at("Options").click();
    await wait(0);
    // Until the dialog has faded in.
    expect(app.focused).toBe("Settings");
    await app.key("Enter");
    expect((await app.dialog()).name).toBe("Flashcard Settings");
    await app.key("Escape");
    expect(app.isDialogOpen).toBe(false);
  });

  it.each([["Options"], ["Statistics"]])("take a second click themselves (%s)", async (entry) => {
    const app = await open();
    await app.key("Enter");
    await app.click("Settings");
    expect(await app.doubleClickOverFail(entry)).toBe(0);
    expect(await app.answers()).toEqual([]);
  });

  it.each([
    ["Cancel"],
    [BESIDE],
    ["Statistics", "Close"],
    ["Statistics", BESIDE],
    ["Options", "Cancel"],
    ["Options", "Save"],
    ["Options", BESIDE],
  ])("rate nothing with the second click that closes them (%s, %s)", async (...way) => {
    const app = await open();
    await app.key("Enter");
    await app.click("Settings");
    if (way.length > 1) await app.click(way[0]);
    expect(await app.doubleClickOverFail(way.at(-1)!)).toBeGreaterThan(0);
    expect(await app.answers()).toEqual([]);
    await app.click("Fail");
    expect(await app.answers()).toEqual(["1:0"]);
  });

  it("rate nothing with the second click that closes the similar words", async () => {
    const spelling = { 1: "待つ", 2: "持つ" };
    const app = await open("simple_srs", "UPDATE srs_cards SET reps = 9, lapses = 8", spelling);
    await app.key("Enter");
    await app.key("1");
    await app.dialog();
    expect(await app.doubleClickOverFail("Dismiss")).toBeGreaterThan(0);
    expect(await app.answers()).toEqual(["1:0"]);
  });

  it("offers what is in the menu, and closes it beside that", async () => {
    const app = await open();
    await app.click("Settings");
    expect(await app.dialog()).toEqual({ name: "Study menu", focused: "Options", around: 0 });
    await app.clickBesideDialog();
    expect(app.isDialogOpen).toBe(false);
    await app.click("Settings");
    await app.click("Statistics");
    expect((await app.dialog()).name).toBe("Study Statistics");
  });

  it("offers the similar words, and closes them beside that", async () => {
    const spelling = { 1: "待つ", 2: "持つ" };
    const app = await open("simple_srs", "UPDATE srs_cards SET reps = 9, lapses = 8", spelling);
    await app.key("Enter");
    await app.key("1");
    const name = "Similar words in your list";
    expect(await app.dialog()).toEqual({ name, focused: name, around: 0 });
    await app.key("Enter");
    expect(app.isDialogOpen).toBe(true);
    await app.clickBesideDialog();
    expect(app.isDialogOpen).toBe(false);
  });
});
