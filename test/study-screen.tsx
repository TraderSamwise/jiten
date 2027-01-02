/**
 * The study screen itself, on a local user database.
 *
 * Only what a test page cannot have is stubbed: native views, animation and the
 * dictionary. The database answers a tick later, as the real drivers do, so two
 * taps can land inside one write.
 */
import React, { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { createTestDb } from "./test-db";
import type { WrappedUserDb } from "@/db/user-db";
import type { DictEntry, FlashcardMode, SrsCardRow, WordList } from "@/db/types";

/** What an effect of the focus gives, for when the page loses it. */
type Leave = void | (() => void);

const h = vi.hoisted(() => ({
  /** Words whose recordings the study page wanted to have before they play. */
  prepared: [] as number[],
  recordings: { prepare: (id: number) => void h.prepared.push(id) },
  userDb: null as unknown,
  listId: "list" as string | undefined,
  markDirty: () => {},
  noteClock: () => {},
  lastSyncAt: null as string | null,
  /** Has each open screen told that it is in view again. */
  focused: new Map<() => Leave, Leave>(),
  goBack: () => {},
  /** Whether what was heard is another word that sounds like the one asked. */
  look: async (_heard: string): Promise<boolean> => false,
  /** Takes a transcript while the screen listens. */
  hear: null as ((heard: string) => void) | null,
  isVoiceMode: false,
  dictDb: {} as object | null,
  spelling: {} as Record<number, string>,
  inKana: [] as number[],
  similar: {} as Record<string, string>,
  twins: {} as Record<number, string[]>,
  otherReadings: {} as Record<number, string[]>,
  /** The words asked about in each look for twins. */
  twinLooks: [] as number[][],
  /** Of the dictionary, by all lookups. */
  entriesRead: 0,
  missing: [] as number[],
  kanji: [] as string[],
  /** The words whose pages were opened in the tab of the session. */
  opened: [] as number[],
  /** What the part above the keyboard was told of it. */
  keyboardRoom: {} as Record<string, unknown>,
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  type Props = Record<string, any>;
  // The study row is moved by translateX and its cards placed by left, so the
  // two together say which card is in view.
  const box = ({ children, className, style }: Props) => {
    const flat = Object.assign({}, ...[style].flat(3).filter(Boolean));
    const x = flat.transform?.find?.((t: Props) => "translateX" in t)?.translateX;
    return React.createElement("div", { className, "data-x": x, "data-left": flat.left }, children);
  };
  const { AppState } = await vi.importActual<Props>("./__mocks__/react-native");
  return {
    AppState,
    Platform: { OS: "web", select: (options: Props) => options.web ?? options.default },
    ActionSheetIOS: {},
    StyleSheet: { create: (styles: Props) => styles },
    View: box,
    ScrollView: box,
    ActivityIndicator: () => React.createElement("span", null, "loading"),
    Modal: ({ visible, children }: Props) =>
      visible ? React.createElement("div", null, children) : null,
    Text: ({ children }: Props) => React.createElement("span", null, children),
    Switch: () => null,
    KeyboardAvoidingView: (props: Props) => {
      h.keyboardRoom = props;
      return box(props);
    },
    TextInput: ({ value, onChangeText, onKeyPress, onSubmitEditing, placeholder }: Props) =>
      React.createElement("input", {
        value,
        placeholder,
        onChange: (event: Props) => onChangeText?.(event.target.value),
        onKeyDown: (event: Props) => {
          onKeyPress?.({ nativeEvent: { key: event.key } });
          if (event.key === "Enter") onSubmitEditing?.();
        },
      }),
    Pressable: ({ children, onPress, onPressIn, onPressOut, disabled, ...rest }: Props) =>
      React.createElement(
        "div",
        {
          role: "button",
          "aria-label": rest.accessibilityLabel,
          onMouseDown: onPressIn,
          onMouseUp: onPressOut,
          onClick: (event: Props) => {
            event.stopPropagation();
            if (!disabled) onPress?.();
          },
        },
        children,
      ),
    useWindowDimensions: () => ({ width: 400, height: 800 }),
  };
});

vi.mock("react-native-reanimated", async () => {
  const React = await import("react");
  const RN = await import("react-native");
  const still = (value: unknown) => value;
  return {
    // Without classes, as on the website.
    default: { View: ({ className: _, ...props }: any) => React.createElement(RN.View, props) },
    useSharedValue: (value: unknown) => React.useRef({ value }).current,
    useAnimatedStyle: (style: () => unknown) => style(),
    withTiming: still,
    withSequence: still,
    cancelAnimation: still,
    interpolate: () => 0,
    runOnJS: still,
    Easing: { inOut: still, out: still, in: still, ease: 0, quad: 0 },
  };
});
vi.mock("react-native-gesture-handler", async () => {
  const React = await import("react");
  const pan: Record<string, unknown> = {};
  for (const name of ["activeOffsetX", "failOffsetY", "onStart", "onUpdate", "onEnd"]) {
    pan[name] = () => pan;
  }
  return {
    GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => children,
    PointerType: { KEY: 3 },
    Gesture: {
      Pan: () => pan,
      Tap: () => ({ onEnd: (onTap: (event: object) => void) => () => onTap({}) }),
      Exclusive: (_pan: unknown, onTap: () => void) => onTap,
    },
    ScrollView: ({ children }: { children: React.ReactNode }) =>
      React.createElement("div", null, children),
    GestureDetector: ({ gesture, children }: { gesture: () => void; children: React.ReactNode }) =>
      React.createElement("div", { "data-testid": "card", onClick: gesture }, children),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ listId: h.listId }),
  useRouter: () => ({ push: () => {} }),
  useNavigation: () => ({ isFocused: () => true }),
  useFocusEffect: (effect: () => Leave) =>
    useEffect(() => {
      h.focused.set(effect, effect());
      return () => {
        h.focused.get(effect)?.();
        h.focused.delete(effect);
      };
    }, [effect]),
  usePathname: () => "/lists/study",
}));
vi.mock("@/lib/navigation", () => ({
  useSafeGoBack: () => h.goBack,
  useTabRouter: () => ({ pushKanji: () => {}, pushWord: (id: number) => h.opened.push(id) }),
}));
vi.mock("@/components/CustomHeaderScreen", () => ({
  CustomHeaderScreen: ({ children }: { children: React.ReactNode }) => children,
  HeaderPlaceholder: () => null,
  NavigatingOverlay: () => null,
  useWebBackdrop: () => ({ insets: {} }),
}));
vi.mock("@/components/BuiltInLists", () => ({
  withBuiltInLists: (Page: React.ComponentType) => Page,
}));
vi.mock("@/components/PitchAccent", () => ({ PitchAccent: () => null, splitMorae: () => [] }));
vi.mock("@/components/MnemonicText", () => ({ MnemonicText: () => null }));
vi.mock("@/components/PrimitiveChips", () => ({ PrimitiveChips: () => null }));
vi.mock("@/components/MnemonicClozeInput", () => ({ MnemonicClozeInput: () => null }));
vi.mock("@/components/DueCardsSection", () => ({ DueCardsSection: () => null }));
vi.mock("@/lib/icons", () => {
  const names = [
    ...["X", "Settings", "Info", "Check", "Mic", "Flag"],
    ...["ChevronLeft", "ChevronRight", "ChevronDown"],
  ];
  return Object.fromEntries(names.map((name) => [name, () => <i>{name}</i>]));
});
vi.mock("@/lib/voice-recognition", () => ({
  useVoiceRecognition: (asked: {
    isOn: boolean;
    enabled: boolean;
    onResult: (heard: string) => void;
  }) => {
    h.hear = asked.enabled ? asked.onResult : null;
    h.isVoiceMode = asked.isOn;
    return { isListening: asked.enabled };
  },
  isVoiceRecognitionAvailable: () => true,
  requestVoicePermissions: async () => true,
}));
vi.mock("@/lib/audio", () => ({ playEntryAudio: () => {} }));
vi.mock("@/db/provider", () => ({
  useDatabase: () => ({ dictDb: h.dictDb, recordings: h.recordings, strokesDb: null }),
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.userDb }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ userId: "local", isSignedIn: true }) }));
vi.mock("@/db/sync-provider", () => ({
  useSync: () => ({
    lastSyncAt: h.lastSyncAt,
    markDirty: () => h.markDirty(),
    noteClock: () => h.noteClock(),
  }),
}));
vi.mock("@/db/search", () => ({
  getEntries: async (_db: unknown, ids: number[]) => {
    h.entriesRead += ids.length;
    return ids.filter((id) => !h.missing.includes(id)).map(word);
  },
}));
vi.mock("@/db/same-sound", () => ({ isSaidLike: (_db: unknown, heard: string) => h.look(heard) }));
vi.mock("@/db/known-ids", () => ({
  keepKnownIds: async (_db: unknown, ids: number[]) => ids.filter((id) => !h.missing.includes(id)),
}));
vi.mock("@/db/same-meaning", () => ({
  readTwinReadings: async (_db: unknown, ids: number[]) => {
    h.twinLooks.push(ids);
    return new Map(ids.filter((id) => id in h.twins).map((id) => [id, h.twins[id]]));
  },
}));
vi.mock("@/db/same-spelling", () => ({
  readOtherReadings: async () =>
    new Map(Object.entries(h.otherReadings).map(([id, readings]) => [Number(id), readings])),
}));
vi.mock("@/db/kanji-search", () => ({
  getKanjiBatchAsync: async (_db: unknown, literals: string[]) =>
    literals
      .filter((literal) => h.kanji.includes(literal))
      .map((literal) => ({ literal, meanings: [], readingsOn: [], readingsKun: [], nanori: [] })),
  getSimilarKanjiAsync: async (_db: unknown, literal: string) =>
    h.similar[literal] ? [{ literal: h.similar[literal], score: 0.9, rank: 1 }] : [],
  getPrimitivesForKanjiAsync: async () => [],
}));

vi.stubGlobal("__DEV__", false);

import StudyScreen from "@/app/(tabs)/lists/study";
import { SRS_CARD_SELECT } from "@/db/srs-card-columns";
import { useListsStore } from "@/stores/lists";

export const LIST = "list";

/** Kana, so that it can be typed. */
export const reading = (id: number) =>
  "な" + [...String(id)].map((digit) => "あいうえおかきくけこ"[Number(digit)]).join("");

function word(id: number): DictEntry {
  return {
    id,
    common: true,
    jlptLevel: null,
    kanji: [{ text: h.spelling[id] ?? `word${id}`, common: true, tags: [] }],
    kana: [{ text: reading(id), romaji: null, common: true, tags: [] }],
    senses: [
      {
        partOfSpeech: [],
        glosses: [{ lang: "eng", text: `meaning${id}` }],
        field: null,
        misc: h.inKana.includes(id) ? "uk" : null,
        info: null,
      },
    ],
    pitchAccents: [],
  };
}

/** How many entries of the dictionary were read since this was last asked. */
export function entriesRead(): number {
  const read = h.entriesRead;
  h.entriesRead = 0;
  return read;
}

/** Makes word 1 and another one easily mixed up. */
export function spellLikeWord1(other: number) {
  h.spelling = { 1: "待つ", [other]: "持つ" };
  h.similar = { 待: "持", 持: "待" };
}

export function spellWords(spelling: Record<number, string>) {
  h.spelling = spelling;
}

/** Words that the dictionary calls usually written in kana. */
export function writeInKana(...ids: number[]) {
  h.inKana = ids;
}

/** Has the dictionary asked for other words that sound like the one on the card. */
export function lookUpSound(look: (heard: string) => Promise<boolean>) {
  h.look = look;
}

/** Whether the screen listens, and whether it keeps the audio session for that. */
export const voice = () => ({ isListening: !!h.hear, hasSession: h.isVoiceMode });

/** What speech recognition made of the learner's words. */
export async function say(transcript: string) {
  if (!h.hear) throw new Error("the screen does not listen");
  const hear = h.hear;
  act(() => hear(transcript));
  await settle();
}

/** Words that other words of the list have the meaning of, by the readings of those. */
export function giveTwins(twins: Record<number, string[]>) {
  h.twins = twins;
}
/** How words that are spelled the same are read. */
export function giveOtherReadings(readings: Record<number, string[]>) {
  h.otherReadings = readings;
}
export const twinLooks = () => h.twinLooks;

/** Words the installed dictionary does not have. */
export function lackWords(...ids: number[]) {
  h.missing = ids;
}

/** A sync is done. */
export async function endSync() {
  h.lastSyncAt = new Date().toISOString();
  redraw();
  await settle();
}

/** What happens when the screen announces a change to the sync. */
export function onMarkDirty(look: () => void) {
  h.markDirty = look;
}

/** What happens when the screen has the clock looked at. */
export function onNoteClock(look: () => void) {
  h.noteClock = look;
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Lets everything under way finish, without moving the clock. */
export async function settle(rounds = 40) {
  for (let i = 0; i < rounds; i++) await act(tick);
}

/** When the card in view may have come up. */
let lookedAt = 0;

/** Moves the clock, timers included. */
export async function wait(ms: number) {
  const before = shown();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
  if (shown() !== before) lookedAt = Date.now();
}

type Raw = ReturnType<typeof createTestDb>;

export interface StudyBench {
  /** The database at once, for the test's own reads and writes. */
  db: Raw;
  /** Refuses the writes this returns true for. */
  refuse: (when: ((sql: string) => boolean) | null) => void;
  /** Has the reads fail that this returns true for. */
  failReads: (when: ((sql: string) => boolean) | null, err?: Error) => void;
  /** Keeps the statements this returns true for waiting, until the result is called. */
  hold: (when: (sql: string) => boolean) => (failure?: Error) => void;
  cards: () => Promise<SrsCardRow[]>;
  card: (word: number) => Promise<SrsCardRow>;
}

/** Real time stops at `at`; the test moves it with `wait`. */
export function useStudyClock(at: string) {
  vi.useFakeTimers({
    now: new Date(at),
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
}

export async function openBench(options: {
  mode: FlashcardMode;
  words: number;
  /** In place of the first words. */
  kanji?: string[];
  listId?: string;
  list?: Record<string, unknown>;
}): Promise<StudyBench> {
  const db = createTestDb();
  const listId = options.listId ?? LIST;
  h.listId = listId;
  const now = new Date(Date.now() - 86_400_000).toISOString();
  await db.runAsync(
    `INSERT INTO lists (id, name, flashcard_mode, configured, created_at, updated_at)
     VALUES (?, 'List', ?, 1, ?, ?)`,
    [listId, options.mode, now, now],
  );
  for (const [column, value] of Object.entries(options.list ?? {})) {
    await db.runAsync(`UPDATE lists SET ${column} = ?`, [value]);
  }
  for (let id = 1; id <= options.words; id++) {
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [`entry${id}`, listId, id, now, id - 1, now],
    );
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
      [`card${id}`, id, listId, now, new Date(Date.parse(now) + id).toISOString(), now],
    );
  }

  let refused: ((sql: string) => boolean) | null = null;
  let failing: { when: (sql: string) => boolean; err: Error } | null = null;
  let held: { when: (sql: string) => boolean; until: Promise<void> } | null = null;
  const later =
    <A extends [sql: string, ...unknown[]], R>(run: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      await tick();
      if (held?.when(args[0])) await held.until;
      if (/^\s*SELECT/i.test(args[0]) && failing?.when(args[0])) throw failing.err;
      const result = await run(...args);
      await tick();
      return result;
    };
  const app: WrappedUserDb = {
    getAllAsync: later(db.getAllAsync) as WrappedUserDb["getAllAsync"],
    getFirstAsync: later(db.getFirstAsync) as WrappedUserDb["getFirstAsync"],
    runAsync: later(async (sql: string, params?: any[]) => {
      if (refused?.(sql)) throw new Error("Write refused");
      return db.runAsync(sql, params);
    }),
    alone: db.alone,
    sync: () => {},
  };
  h.userDb = app;
  h.kanji = options.kanji ?? [];
  for (const [i, literal] of h.kanji.entries())
    for (const table of ["list_entries", "srs_cards"])
      await db.runAsync(`UPDATE ${table} SET entry_id = 0, kanji_literal = ? WHERE entry_id = ?`, [
        literal,
        i + 1,
      ]);
  await useListsStore.getState().load(db);

  const cards = () =>
    db.getAllAsync<SrsCardRow>(`${SRS_CARD_SELECT} FROM srs_cards ORDER BY entry_id`);
  return {
    db,
    failReads: (when, err = new Error("disk I/O error")) => {
      failing = when && { when, err };
    },
    refuse: (when) => {
      refused = when;
    },
    hold: (when) => {
      let end = (_failure?: Error) => {};
      const until = new Promise<void>((resolve, reject) => {
        end = (failure) => (failure ? reject(failure) : resolve());
      });
      until.catch(() => {});
      held = { when, until };
      return (failure) => {
        held = null;
        end(failure);
      };
    },
    cards,
    card: async (id) => (await cards()).find((row) => row.entryId === id)!,
  };
}

let redraw = () => {};

export async function openScreen(Screen: React.ComponentType) {
  const { rerender } = render(<Screen />);
  redraw = () => rerender(<Screen />);
  await wait(100);
  lookedAt = Date.now();
}

/** The full dictionary takes the place of the small one. */
export async function swapDictionary() {
  h.dictDb = {};
  redraw();
  await settle();
}

/** Another window takes the dictionary, or hands it back. */
export async function holdDictionary(held: boolean) {
  h.dictDb = held ? {} : null;
  redraw();
  await settle();
}

/** The next screen to open is that of another list, or of all of them. */
export function studyList(id: string | undefined) {
  h.listId = id;
}

/** As an address without the list opens it. */
export async function openStudyOfNoList() {
  h.userDb = createTestDb();
  h.listId = undefined;
  await openScreen(StudyScreen);
}

export const openStudy = () => openScreen(StudyScreen);

/** The learner comes back to the tab of this session from one where another was open. */
export async function comeBack() {
  await act(async () => {
    for (const effect of [...h.focused.keys()]) h.focused.set(effect, effect());
  });
  await settle();
  lookedAt = Date.now();
}

/** Another page opens over this one, which stays as it is. */
export async function coverPage() {
  await act(async () => {
    for (const [effect, leave] of [...h.focused]) {
      leave?.();
      h.focused.set(effect, undefined);
    }
  });
}

export function onGoBack(look: () => void) {
  h.goBack = look;
}

/** Another window takes the user's database, or hands it back. */
export async function holdUserDb(held: boolean) {
  const db = h.userDb ?? takenDb;
  takenDb = held ? null : db;
  h.userDb = held ? db : null;
  redraw();
  await settle();
}
let takenDb: unknown = null;

export async function leaveStudy() {
  h.spelling = {};
  h.similar = {};
  h.missing = [];
  h.inKana = [];
  h.look = async () => false;
  h.twins = {};
  h.otherReadings = {};
  h.twinLooks = [];
  h.kanji = [];
  h.dictDb = {};
  h.noteClock = h.markDirty = h.goBack = redraw = () => {};
  cleanup();
  await settle();
}

export const storedList = (): WordList =>
  useListsStore.getState().lists.find((l) => l.id === LIST)!;

/** The word the learner is looking at. */
export function shown(): number | null {
  const row = document.querySelector<HTMLElement>("[data-x]");
  if (!row) return null;
  const at = -Number(row.dataset.x);
  const card = [...row.children].find((el) => Number((el as HTMLElement).dataset.left) === at);
  const texts = [...(card?.querySelectorAll("span") ?? [])].map((span) => span.textContent);
  const text = texts.find((label) => /^word\d+$/.test(label ?? ""));
  return text ? Number(text.slice(4)) : null;
}

/** A tap on the card, which turns it over. */
export async function flip() {
  fireEvent.click(screen.getAllByTestId("card")[0]);
  await settle();
}

const button = (label: string | RegExp) => screen.getAllByText(label).at(-1)!;

/** One tap, not waiting for what it sets going. */
export function tap(label: string | RegExp) {
  const target = button(label);
  fireEvent.mouseDown(target);
  fireEvent.mouseUp(target);
  fireEvent.click(target);
}

/** The words that were looked up since the last call. */
/** How a screen makes room for the keyboard. */
export const keyboardRoom = () => h.keyboardRoom;
export const wordsOpened = () => h.opened.splice(0);
export const wordsPrepared = () => h.prepared.splice(0);

/** Long enough that a tap on the card in view is not taken for the last one's double. */
export async function look() {
  const sinceLast = Date.now() - lookedAt;
  if (sinceLast >= 0 && sinceLast < 300) await wait(300 - sinceLast);
  lookedAt = Date.now();
}

/** A tap made after a look at the screen. */
export async function press(label: string | RegExp) {
  await look();
  tap(label);
  await settle();
}

/** Taps the flag of the card in view; `press` would find that of the card under it. */
export async function pressFlag() {
  await look();
  fireEvent.click(screen.getAllByText("Flag")[0]);
  await settle();
}

/** Taps answered one after the other, with nothing drawn in between. */
export async function slowTaps(...labels: (string | RegExp)[]) {
  await look();
  await act(async () => {
    for (const label of labels) {
      tap(label);
      for (let i = 0; i < 40; i++) await tick();
    }
  });
  await settle();
}

export function key(name: string, repeat = false) {
  fireEvent.keyDown(document, { key: name, repeat });
}

export const has = (label: string | RegExp) => screen.queryAllByText(label).length > 0;
