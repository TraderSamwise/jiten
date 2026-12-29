import AsyncStorage from "@react-native-async-storage/async-storage";
import { atomWithStorage, createJSONStorage, unwrap } from "jotai/utils";
import { focusAtom } from "jotai-optics";
import {
  defaultReaderFuriganaRuleLevels,
  type FuriganaMatchLevel,
  type ReaderFuriganaRule,
} from "@tradersamwise/jiten-reader-react-native";

// ─── Types ───

export type ThemePreference = "system" | "light" | "dark";
export type FuriganaMode = "off" | "auto" | "on";
export type {
  FuriganaMatchLevel,
  ReaderFuriganaRule,
} from "@tradersamwise/jiten-reader-react-native";
export type ConnectGameMode = "timed" | "survival" | "zen";
export type TimedDuration = 60 | 90 | 120;
export type SpeedPreset = "easy" | "normal" | "hard";
export type WordFilterMode = "review" | "learn" | "all";
export type ConnectBubbleKinds = { kanji: boolean; reading: boolean; meaning: boolean };

// ─── Defaults ───

export {
  defaultFuriganaMatchLevels,
  defaultReaderFuriganaRuleLevels,
} from "@tradersamwise/jiten-reader-react-native";

export const defaultSettings = Object.freeze({
  theme: "system" as ThemePreference,
  typingFuriganaMode: "auto" as FuriganaMode,
  typingShowPitch: true as boolean,
  typingPlayAudio: false as boolean,
  readerSourceFurigana: true as boolean,
  readerNameFurigana: false as boolean,
  readerCounterFurigana: false as boolean,
  readerBookmarkHighlights: false as boolean,
  /**
   * Lists whose words the reader must NOT highlight. Excluded rather than
   * included so a list made later is highlighted without being opted in, and
   * because every list at once marks about a third of a page.
   */
  readerHighlightExcludedListIds: [] as string[],
  readerFuriganaRuleLevels: defaultReaderFuriganaRuleLevels as Record<
    ReaderFuriganaRule,
    Record<FuriganaMatchLevel, boolean>
  >,
  readerPageAnimations: true as boolean,
  connectGameMode: "timed" as ConnectGameMode,
  connectTimedDuration: 90 as TimedDuration,
  connectSpeedPreset: "normal" as SpeedPreset,
  connectBubbleKinds: { kanji: true, reading: true, meaning: false } as ConnectBubbleKinds,
  typingWordFilter: "all" as WordFilterMode,
  contextWordFilter: "all" as WordFilterMode,
  contextShowEnglish: true as boolean,
  contextPlayAudio: false as boolean,
  fillBlankWordFilter: "all" as WordFilterMode,
  // Off by default: hiding the readings is what makes it a recognition test
  fillBlankShowFurigana: false as boolean,
  fillBlankShowEnglish: true as boolean,
  fillBlankPlayAudio: false as boolean,
  showRomaji: false as boolean,
  showPitchAccent: true as boolean,
  showPitchAccentType: false as boolean,
  flashcardFlipAnimation: true as boolean,
  flashcardSwipeAnimation: true as boolean,
  flashcardButtonAnimation: true as boolean,
  dayResetHour: 3 as number,
  smartReviewDays: 7 as number | null,
  /** The version that the user did not want for now, which is then offered in the settings only. */
  dismissedDictUpdate: null as number | null,
  /** The accounts that let their text go to OpenAI. Here, so that the answer stays on the device. */
  aiAllowedUserIds: [] as string[],
});

export type AppSettings = typeof defaultSettings;

// ─── Merging storage adapter ───
// On read, merges stored partial into defaults so newly-added fields get defaults.

// SSR-safe no-op storage for server-side rendering (Vercel static export).
// AsyncStorage's web shim accesses `window` at call time, which crashes in Node.
const noopStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

function isServer() {
  return typeof window === "undefined";
}

function createMergingStorage() {
  const base = createJSONStorage<AppSettings>(
    () => (isServer() ? noopStorage : AsyncStorage) as any,
  );
  const getItem = async (key: string, initialValue: AppSettings): Promise<AppSettings> => {
    if (isServer()) return initialValue;
    return { ...initialValue, ...(await base.getItem(key, initialValue)) };
  };
  return {
    ...base,
    getItem,
    // Every write saves all settings, so a window has to know what another one changed.
    subscribe: (key: string, callback: (value: AppSettings) => void, initialValue: AppSettings) => {
      // Only a browser has several windows.
      if (isServer() || !window.addEventListener) return () => {};
      const readAgain = () => void getItem(key, initialValue).then(callback);
      const onStorage = (event: StorageEvent) => {
        if (event.key === key) readAgain();
      };
      // A page kept for the back button is not told of what it missed.
      const onPageShow = (event: PageTransitionEvent) => {
        if (event.persisted) readAgain();
      };
      window.addEventListener("storage", onStorage);
      window.addEventListener("pageshow", onPageShow);
      return () => {
        window.removeEventListener("storage", onStorage);
        window.removeEventListener("pageshow", onPageShow);
      };
    },
  };
}

// ─── Atoms ───

const asyncSettingsAtom = atomWithStorage<AppSettings>(
  "settings",
  defaultSettings,
  createMergingStorage(),
  { getOnInit: true },
);

export const settingsAtom = unwrap(asyncSettingsAtom, (prev) => prev ?? defaultSettings);

// ─── Focused atoms ───

export const dismissedDictUpdateAtom = focusAtom(settingsAtom, (o) =>
  o.prop("dismissedDictUpdate"),
);
export const aiAllowedUserIdsAtom = focusAtom(settingsAtom, (o) => o.prop("aiAllowedUserIds"));
export const themeAtom = focusAtom(settingsAtom, (o) => o.prop("theme"));
export const typingFuriganaModeAtom = focusAtom(settingsAtom, (o) => o.prop("typingFuriganaMode"));
export const typingShowPitchAtom = focusAtom(settingsAtom, (o) => o.prop("typingShowPitch"));
export const typingPlayAudioAtom = focusAtom(settingsAtom, (o) => o.prop("typingPlayAudio"));
export const readerSourceFuriganaAtom = focusAtom(settingsAtom, (o) =>
  o.prop("readerSourceFurigana"),
);
export const readerNameFuriganaAtom = focusAtom(settingsAtom, (o) => o.prop("readerNameFurigana"));
export const readerCounterFuriganaAtom = focusAtom(settingsAtom, (o) =>
  o.prop("readerCounterFurigana"),
);
export const readerBookmarkHighlightsAtom = focusAtom(settingsAtom, (o) =>
  o.prop("readerBookmarkHighlights"),
);
export const readerHighlightExcludedListIdsAtom = focusAtom(settingsAtom, (o) =>
  o.prop("readerHighlightExcludedListIds"),
);
export const readerFuriganaRuleLevelsAtom = focusAtom(settingsAtom, (o) =>
  o.prop("readerFuriganaRuleLevels"),
);
export const readerPageAnimationsAtom = focusAtom(settingsAtom, (o) =>
  o.prop("readerPageAnimations"),
);
export const connectGameModeAtom = focusAtom(settingsAtom, (o) => o.prop("connectGameMode"));
export const connectTimedDurationAtom = focusAtom(settingsAtom, (o) =>
  o.prop("connectTimedDuration"),
);
export const connectSpeedPresetAtom = focusAtom(settingsAtom, (o) => o.prop("connectSpeedPreset"));
export const connectBubbleKindsAtom = focusAtom(settingsAtom, (o) => o.prop("connectBubbleKinds"));
export const typingWordFilterAtom = focusAtom(settingsAtom, (o) => o.prop("typingWordFilter"));
export const contextWordFilterAtom = focusAtom(settingsAtom, (o) => o.prop("contextWordFilter"));
export const contextShowEnglishAtom = focusAtom(settingsAtom, (o) => o.prop("contextShowEnglish"));
export const contextPlayAudioAtom = focusAtom(settingsAtom, (o) => o.prop("contextPlayAudio"));
export const fillBlankWordFilterAtom = focusAtom(settingsAtom, (o) =>
  o.prop("fillBlankWordFilter"),
);
export const fillBlankShowFuriganaAtom = focusAtom(settingsAtom, (o) =>
  o.prop("fillBlankShowFurigana"),
);
export const fillBlankShowEnglishAtom = focusAtom(settingsAtom, (o) =>
  o.prop("fillBlankShowEnglish"),
);
export const fillBlankPlayAudioAtom = focusAtom(settingsAtom, (o) => o.prop("fillBlankPlayAudio"));
export const showRomajiAtom = focusAtom(settingsAtom, (o) => o.prop("showRomaji"));
export const showPitchAccentAtom = focusAtom(settingsAtom, (o) => o.prop("showPitchAccent"));
export const showPitchAccentTypeAtom = focusAtom(settingsAtom, (o) =>
  o.prop("showPitchAccentType"),
);
export const flashcardFlipAnimationAtom = focusAtom(settingsAtom, (o) =>
  o.prop("flashcardFlipAnimation"),
);
export const flashcardSwipeAnimationAtom = focusAtom(settingsAtom, (o) =>
  o.prop("flashcardSwipeAnimation"),
);
export const flashcardButtonAnimationAtom = focusAtom(settingsAtom, (o) =>
  o.prop("flashcardButtonAnimation"),
);
export const dayResetHourAtom = focusAtom(settingsAtom, (o) => o.prop("dayResetHour"));
export const smartReviewDaysAtom = focusAtom(settingsAtom, (o) => o.prop("smartReviewDays"));
