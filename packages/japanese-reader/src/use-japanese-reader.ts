import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Dimensions } from "react-native";
import {
  calcCharsPerPage,
  generateReaderHtml,
  getReaderProgressFlushMode,
  isBookFinished,
  bookTextToHtml,
  hasReadings,
  parseStoredBook,
  placeNow,
  shipsOwnRuby,
  sliceContent,
  type BookFormat,
  type TextFormat,
  type TextModel,
} from "@tradersamwise/jiten-reader-core";
import type { JapaneseReaderBackend, ReaderBookSource, ReaderSqlDb } from "./backend";
import { truncateHtmlAtVisibleChars } from "./html-slice";
import {
  type BookmarkPlacements,
  type PageAnalysis,
  analysePage,
  bookmarksInsideSpan,
  matchPage,
} from "./bookmarks";
import {
  applyFuriganaToHtml,
  buildFuriganaKanjiSet,
  extractSurfacesFromHtml,
  injectRubySpacers,
  applyFuriganaPinsToSourceRuby,
  resolveFuriganaBatch,
  stripRubyTags,
  type FuriganaEntry,
  type FuriganaKanjiSet,
} from "./furigana";
import { hasFuriganaActive, hasInjectedFuriganaActive } from "./furigana-active";
import { furiganaReadingCandidates, type FuriganaReadingCandidate } from "./furigana-pins";
import type { FuriganaMatchLevel, ReaderFuriganaRule } from "./furigana-types";
import {
  autoLookupInText,
  autoSelectionLookup,
  nameLookup,
  nameLookupWithOffset,
  okuriganaStartsForTap,
  selectionLookup,
  smartLookupWithOffset,
} from "./lookup";
import { lookupEntriesByIds } from "./lookup-db";
import { wordsOnPage, type ReaderPageWord } from "./page-words";
import { NEAR, shownText, textAround } from "./person-names";
import { prepareWordCosts } from "./word-boundaries";
import type {
  LookupResult,
  ReaderBookRecord,
  ReaderBookSourceKind,
  ReaderBookmarkMembership,
  ReaderLookupMode,
  ReaderViewProps,
  ReaderViewRef,
} from "./types";

/** Shown too when the furigana of an open book change, so the words are not of opening one. */
type ReaderLoadStage = "preparing" | "parsing" | "generatingPages" | "generatingFurigana";

const READER_LOAD_STAGE_META: Record<ReaderLoadStage, { title: string; detail: string }> = {
  preparing: { title: "Preparing the book", detail: "This takes a moment" },
  parsing: { title: "Preparing the book", detail: "Reading the text" },
  generatingPages: { title: "Preparing the book", detail: "Laying out the pages" },
  generatingFurigana: { title: "Adding furigana", detail: "Finding how the kanji are read" },
};

const READER_LOAD_STEP_DURATION_MS = 1000;
/** What a reload or a crash of the page can lose. Pages turned faster are saved together. */
const READ_PROGRESS_FLUSH_MS = 250;
/** After so many pages a jump was meant, and its way back goes. */
const TURNS_TO_READ_ON = 3;
const READER_LOAD_DISMISS_DELAY_MS = 220;
const SLICE_RENDER_CACHE_LIMIT = 48;
const TAP_TOOLTIP_FALLBACK_MS = 1000;
/** A page that runs answers at once. One that the phone has ended does not at all. */
const PAGE_TEXT_TIMEOUT_MS = 5000;
const warnedKeys = new Set<string>();

export interface JapaneseReaderSettings {
  pageAnimations: boolean;
  sourceFuriganaEnabled: boolean;
  readerCounterFurigana: boolean;
  readerNameFurigana: boolean;
  readerBookmarkHighlights: boolean;
  furiganaRuleLevels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>;
}

export interface JapaneseReaderSettingsDraft extends JapaneseReaderSettings {
  fontSize: number;
}

export interface JapaneseReaderSettingsActions {
  setPageAnimations: (value: boolean) => void;
  setSourceFuriganaEnabled: (value: boolean) => void;
  setReaderCounterFurigana: (value: boolean) => void;
  setReaderNameFurigana: (value: boolean) => void;
  setReaderBookmarkHighlights: (value: boolean) => void;
  setFuriganaRuleLevels: (
    value: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>,
  ) => void;
}

export interface ReaderSelectionTooltip {
  text: string;
  /** Reader-viewport coordinates anchored to the selected text bounds. */
  x: number;
  y: number;
}

export interface ReaderLoadingState {
  runId: number;
  visible: boolean;
  title: string;
  detail: string;
  currentStep: number;
  totalSteps: number;
  stepDurationMs: number;
}

export interface UseJapaneseReaderOptions {
  bookId: string;
  /**
   * Null until there is one: the reader then waits, and calls no book missing. Compared by
   * identity: for a different object the book is read again, and the page goes to its place
   * if that is another now and no page was turned here since the last save.
   */
  bookSource: ReaderBookSource | null;
  backend: JapaneseReaderBackend;
  settings: JapaneseReaderSettings;
  settingsActions: JapaneseReaderSettingsActions;
  isDark: boolean;
  initialLookupMode?: ReaderLookupMode;
  onMissingCapabilityWarning?: (message: string) => void;
  /**
   * A press did not turn the page, as the text after or before it could not be rendered. Each further
   * press tries again, and is not told of until a part has been there in between.
   */
  onPartFailed?: (part: "next" | "previous", error: unknown) => void;
}

export interface UseJapaneseReaderResult {
  book: ReaderBookRecord | null;
  missingBook: boolean;
  html: string | null;
  fontSize: number;
  hasSourceFurigana: boolean;
  lookupMode: ReaderLookupMode;
  setLookupMode: (mode: ReaderLookupMode) => void;
  cycleLookupMode: () => void;
  readerViewRef: React.RefObject<ReaderViewRef | null>;
  readerViewProps: ReaderViewProps | null;
  loadingState: ReaderLoadingState;
  lookupResults: LookupResult[];
  lookupLoading: boolean;
  lookupError: string | null;
  /** The text the current lookup ran on, so an empty result can name it. */
  lookupQuery: string | null;
  showLookupPopup: boolean;
  closeLookupPopup: () => void;
  copyTooltip: ReaderSelectionTooltip | null;
  copied: boolean;
  handleCopy: () => void;
  clearCopyTooltip: () => void;
  showJumpSlider: boolean;
  dismissJumpSlider: () => void;
  jumpPercent: number;
  jumpToPercent: (percent: number) => Promise<void>;
  /** Where the book was read before a jump, in percent. Gone once some pages were turned since. */
  wayBack: string | null;
  goWayBack: () => Promise<void>;
  /** Another number each time somebody tries to turn a page past the last one, and 0 once they left it. */
  timesPastEnd: number;
  createSettingsDraft: () => JapaneseReaderSettingsDraft;
  applySettingsDraft: (draft: JapaneseReaderSettingsDraft) => void;
  patchBook: (patch: Partial<ReaderBookRecord>) => void;
  /** The readings this book has been told to use, run → reading ("" = none). */
  furiganaPins: ReadonlyMap<string, string>;
  setFuriganaPin: (surface: string, reading: string) => Promise<void>;
  clearFuriganaPin: (surface: string) => Promise<void>;
  clearAllFuriganaPins: () => Promise<void>;
  /** What a long press is asking about, while the sheet is open. */
  furiganaPinTarget: ReaderFuriganaPinTarget | null;
  closeFuriganaPinSheet: () => void;
  /** The list of the words on the page shown, while it is open. Nothing is worked out for it before. */
  pageWords: ReaderPageWords | null;
  openPageWords: () => void;
  closePageWords: () => void;
  /** As a tap on the word in the book. */
  tapPageWord: (word: ReaderPageWord) => void;
}

export type ReaderPageWords =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; words: ReaderPageWord[] };

/** The run a long press landed on, and what it could be read as. */
export interface ReaderFuriganaPinTarget {
  run: string;
  /** Null until the dictionaries have answered. */
  candidates: FuriganaReadingCandidate[] | null;
  /** The reading pinned for this run, or null when none is. */
  pinnedReading: string | null;
}

type ReaderSettingsDiff = {
  fontSizeChanged: boolean;
  pageAnimationsChanged: boolean;
  bookmarkHighlightsChanged: boolean;
  furiganaChanged: boolean;
  anyChanged: boolean;
};

type ReaderTransformSettingsSnapshot = {
  sourceFuriganaEnabled: boolean;
  readerCounterFurigana: boolean;
  readerNameFurigana: boolean;
  furiganaRuleLevelsKey: string;
  /** Pinned readings are part of the furigana a page shows, so a change repaints it. */
  furiganaPinsKey: string;
  /**
   * The handles themselves: one database replacing another is truthy both times.
   * Null when no reading on the page can come from it, so a swap is not a change.
   */
  dictDb: ReaderSqlDb | null;
  extendedDb: ReaderSqlDb | null;
};

/** The part of the book the page has been given, and what its reports refer to. */
interface PageSlice {
  id: number;
  startChar: number;
  endChar: number;
  /** Each as it was rendered, by where it starts in the book. */
  pieces: { startChar: number; html: string }[];
  hasFurigana: boolean;
  /** From asking for the content before this slice until the page has it. */
  backPrefetching: boolean;
  /** While the content after this slice is rendered: a second one would cut off what came since. */
  nextPrefetching: boolean;
  /** At the edge of this slice a press waits for the part behind it. */
  turnAwaited: "next" | "previous" | null;
}

/** So many pages before the loaded text begins or ends, more is asked for, in time for fast turns. */
const PAGES_AHEAD_OF_EDGE = 5;

const htmlOf = (slice: PageSlice | null) => slice?.pieces.map(({ html }) => html).join("") ?? "";

function warnOnce(key: string, message: string, onWarning?: (message: string) => void) {
  if (warnedKeys.has(key)) return;
  warnedKeys.add(key);
  if (onWarning) {
    onWarning(message);
    return;
  }
  const isDev = typeof __DEV__ !== "undefined" ? __DEV__ : process.env.NODE_ENV !== "production";
  if (isDev) console.warn(`[japanese-reader] ${message}`);
}

function buildReaderLoadSequence({
  needsParsing,
  needsFurigana,
}: {
  needsParsing: boolean;
  needsFurigana: boolean;
}): ReaderLoadStage[] {
  const stages: ReaderLoadStage[] = ["preparing"];
  if (needsParsing) stages.push("parsing");
  stages.push("generatingPages");
  if (needsFurigana) stages.push("generatingFurigana");
  return stages;
}

/** The databases a page of this book takes readings from, for the settings snapshot. */
function getReadingSources(
  { dictDb = null, extendedDb = null }: JapaneseReaderBackend,
  source: ReaderBookSourceKind,
  rawContent: string,
  showNames: boolean,
  showCounters: boolean,
  ruleLevels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>,
): Pick<ReaderTransformSettingsSnapshot, "dictDb" | "extendedDb"> {
  if (shipsOwnRuby(source, rawContent)) return { dictDb: null, extendedDb: null };
  // The readings of counts are in the extended one, whatever the settings for names and counters.
  const isActive = hasInjectedFuriganaActive(showNames, showCounters, ruleLevels);
  return { dictDb: isActive ? dictDb : null, extendedDb: isActive ? extendedDb : null };
}

async function buildInjectedFuriganaKanjiSet(
  dictDb: NonNullable<JapaneseReaderBackend["dictDb"]>,
  ruleLevels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>,
  showNames: boolean,
  showCounters: boolean,
): Promise<FuriganaKanjiSet | null> {
  const hasRuleBasedFurigana = Object.values(ruleLevels).some((levels) =>
    Object.values(levels).some(Boolean),
  );
  if (hasRuleBasedFurigana) {
    return buildFuriganaKanjiSet(dictDb, ruleLevels.matchAnyKanji);
  }
  if (showNames || showCounters) {
    return { all: true, chars: new Set() };
  }
  return null;
}

function getReaderThemePayload(isDark: boolean) {
  return {
    bg: isDark ? "#18181b" : "#fafaf9",
    fg: isDark ? "#fafafa" : "#18181b",
    rubyColor: isDark ? "#a1a1aa" : "#71717a",
    highlightBg: isDark ? "#2e2e5f" : "#d5d5eb",
    bookmarkBg: "rgba(180, 170, 98, 0.28)",
  };
}

/**
 * A string that changes whenever any pinned reading does.
 *
 * JSON rather than `run=reading` joined by a separator: a reading containing
 * the separator would make two different pin sets share a key, and the key is
 * what tells the reader to repaint.
 */
function furiganaPinsCacheKey(pins: ReadonlyMap<string, string>): string {
  if (pins.size === 0) return "";
  return JSON.stringify([...pins.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function ruleLevelsEqual(
  a: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>,
  b: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>,
): boolean {
  const rules = Object.keys(a) as ReaderFuriganaRule[];
  for (const rule of rules) {
    const levels = Object.keys(a[rule]) as FuriganaMatchLevel[];
    for (const level of levels) {
      if (a[rule][level] !== b[rule][level]) return false;
    }
  }
  return true;
}

function cloneRuleLevels(
  levels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>,
): Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>> {
  return {
    matchAnyKanji: { ...levels.matchAnyKanji },
    matchWordLevel: { ...levels.matchWordLevel },
    matchIrregularReading: { ...levels.matchIrregularReading },
    matchMostlyKunyomi: { ...levels.matchMostlyKunyomi },
    matchMostlyOnyomi: { ...levels.matchMostlyOnyomi },
    matchMixedOnKun: { ...levels.matchMixedOnKun },
  };
}

function getReaderSettingsDiff(
  current: JapaneseReaderSettingsDraft,
  draft: JapaneseReaderSettingsDraft,
): ReaderSettingsDiff {
  const fontSizeChanged = current.fontSize !== draft.fontSize;
  const pageAnimationsChanged = current.pageAnimations !== draft.pageAnimations;
  const bookmarkHighlightsChanged =
    current.readerBookmarkHighlights !== draft.readerBookmarkHighlights;
  const furiganaChanged =
    current.sourceFuriganaEnabled !== draft.sourceFuriganaEnabled ||
    current.readerCounterFurigana !== draft.readerCounterFurigana ||
    current.readerNameFurigana !== draft.readerNameFurigana ||
    !ruleLevelsEqual(current.furiganaRuleLevels, draft.furiganaRuleLevels);
  return {
    fontSizeChanged,
    pageAnimationsChanged,
    bookmarkHighlightsChanged,
    furiganaChanged,
    anyChanged:
      fontSizeChanged || pageAnimationsChanged || bookmarkHighlightsChanged || furiganaChanged,
  };
}

function transformSettingsSnapshotsEqual(
  a: ReaderTransformSettingsSnapshot | null,
  b: ReaderTransformSettingsSnapshot,
): boolean {
  if (!a) return false;
  return (
    a.sourceFuriganaEnabled === b.sourceFuriganaEnabled &&
    a.readerCounterFurigana === b.readerCounterFurigana &&
    a.readerNameFurigana === b.readerNameFurigana &&
    a.furiganaRuleLevelsKey === b.furiganaRuleLevelsKey &&
    a.furiganaPinsKey === b.furiganaPinsKey &&
    a.dictDb === b.dictDb &&
    a.extendedDb === b.extendedDb
  );
}

export function useJapaneseReader({
  bookId,
  bookSource,
  backend,
  settings,
  settingsActions,
  isDark,
  initialLookupMode = "auto",
  onMissingCapabilityWarning,
  onPartFailed,
}: UseJapaneseReaderOptions): UseJapaneseReaderResult {
  const { dictDb, extendedDb = null, bookmarks, furiganaPins } = backend;
  const {
    pageAnimations,
    sourceFuriganaEnabled,
    readerCounterFurigana,
    readerNameFurigana,
    readerBookmarkHighlights,
    furiganaRuleLevels,
  } = settings;
  const readerViewRef = useRef<ReaderViewRef>(null);
  const initialScrollFiredRef = useRef(false);
  const [book, setBook] = useState<ReaderBookRecord | null>(null);
  const [missingBook, setMissingBook] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(22);
  const [lookupResults, setLookupResults] = useState<LookupResult[]>([]);
  const [showLookupPopup, setShowLookupPopup] = useState(false);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupQuery, setLookupQuery] = useState<string | null>(null);
  const [copyTooltip, setCopyTooltip] = useState<ReaderSelectionTooltip | null>(null);
  const [copied, setCopied] = useState(false);
  const [lookupMode, setLookupMode] = useState<ReaderLookupMode>(initialLookupMode);
  const [showJumpSlider, setShowJumpSlider] = useState(false);
  const [timesPastEnd, setTimesPastEnd] = useState(0);
  const lastTimePastEndRef = useRef(0);
  /** The place that a jump left, and the pages turned since. */
  const [left, showLeft] = useState<{ charOffset: number; turns: number } | null>(null);
  const leftRef = useRef(left);
  /** A jump left the book finished there, and it is so again on the way back. */
  const finishedAtRef = useRef<number | null>(null);
  const setLeft = useCallback((next: typeof left) => {
    leftRef.current = next;
    showLeft(next);
  }, []);
  const [hasSourceFurigana, setHasSourceFurigana] = useState(false);
  const [loadingState, setLoadingState] = useState<ReaderLoadingState>({
    runId: 0,
    visible: true,
    title: READER_LOAD_STAGE_META.preparing.title,
    detail: READER_LOAD_STAGE_META.preparing.detail,
    currentStep: 1,
    totalSteps: 1,
    stepDurationMs: READER_LOAD_STEP_DURATION_MS,
  });

  const lookupModeRef = useRef<ReaderLookupMode>(initialLookupMode);
  const readerLoadTokenRef = useRef(0);
  const readerLoadDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modelRef = useRef<TextModel | null>(null);
  const htmlRef = useRef<string | null>(null);
  const loadedBookSignatureRef = useRef<{ bookId: string; rawContent: string } | null>(null);
  const lastSliceIdRef = useRef(0);
  /** The slice last sent. Reports about any other are ignored; all are while this is null. */
  const sliceRef = useRef<PageSlice | null>(null);
  /** What the document's own HTML holds, and so what it shows whenever it boots. */
  const bootSliceRef = useRef<PageSlice | null>(null);
  const documentReadyRef = useRef(false);
  const formatRef = useRef<BookFormat>("plain");
  const kanjiSetRef = useRef<FuriganaKanjiSet | null>(null);
  const hasSourceFuriganaRef = useRef(false);
  const furiganaEntryCacheRef = useRef<Map<string, FuriganaEntry | null>>(new Map());
  const baseSliceHtmlCacheRef = useRef<Map<string, string>>(new Map());
  const furiganaSliceHtmlCacheRef = useRef<Map<string, string>>(new Map());
  /** Moves whenever the furigana caches are cleared, so a render begun before is dropped. */
  const furiganaEpochRef = useRef(0);
  const dictDbRef = useRef(dictDb);
  const extendedDbRef = useRef(extendedDb);
  const bookSourceRef = useRef(bookSource);
  /**
   * The reload being rendered, and where it goes unless that is wherever the
   * page has got to by then. A newer one takes its place.
   */
  const reloadRef = useRef<{ jumpTo: number | null } | null>(null);
  const appliedTransformSettingsRef = useRef<ReaderTransformSettingsSnapshot | null>(null);
  const bookmarkHighlightRequestRef = useRef(0);
  const scrollPosRef = useRef(0);
  /** How long the open book is. A place is saved only with it, or it would be converted again. */
  const totalCharsRef = useRef(0);
  const pendingReadCompleteRef = useRef(false);
  const lastPersistedCharOffsetRef = useRef(0);
  const lastPersistedReadCompleteRef = useRef(false);
  /** Whether a place reached here has been saved, not only the one the book opened at. */
  const wasSavedHereRef = useRef(false);
  const progressFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightPlacementRequestRef = useRef(0);
  /** The latest look-up. A long press counts for the highlight, but looks nothing up. */
  const lookupRef = useRef(0);
  const pendingTapTooltipRef = useRef<{
    placementId: number;
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const pendingTapTooltipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sourceFuriganaEnabledRef = useRef(sourceFuriganaEnabled);
  const readerCounterFuriganaRef = useRef(readerCounterFurigana);
  const readerNameFuriganaRef = useRef(readerNameFurigana);
  const readerBookmarkHighlightsRef = useRef(readerBookmarkHighlights);
  const furiganaRuleLevelsRef = useRef(furiganaRuleLevels);
  const pageAnimationsRef = useRef(pageAnimations);
  const isDarkRef = useRef(isDark);
  const fontSizeRef = useRef(fontSize);
  const bookmarkMembershipRef = useRef<ReaderBookmarkMembership | null>(bookmarks ?? null);
  /**
   * What is painted in the current slice, and for which words. That is what
   * lets a tap name the bookmarked word inside its span. A promise, as a tap
   * can come before they are found.
   */
  const bookmarkPlacementsRef = useRef<Promise<BookmarkPlacements[]>>(Promise.resolve([]));
  /**
   * The matcher's reading of the page it last read, so that saving a word
   * repaints instead of re-reading, and text that arrives is read alone. Only
   * the HTML can invalidate it: it does not know what is bookmarked.
   */
  const bookmarkAnalysisRef = useRef<{
    html: string;
    dictDb: ReaderSqlDb;
    analysis: PageAnalysis;
  } | null>(null);
  /** The one that is being made or was last. */
  const bookmarkAnalysisRunRef = useRef<Promise<unknown>>(Promise.resolve());
  /** Readings this book has been told to use, keyed on the run the page spells. */
  const furiganaPinsRef = useRef<ReadonlyMap<string, string>>(new Map());
  const [furiganaPinsKey, setFuriganaPinsKey] = useState("");
  const [furiganaPinTarget, setFuriganaPinTarget] = useState<ReaderFuriganaPinTarget | null>(null);
  /** Only the latest long press may fill the sheet. */
  const furiganaPinRequestRef = useRef(0);

  useEffect(() => {
    sourceFuriganaEnabledRef.current = sourceFuriganaEnabled;
    readerCounterFuriganaRef.current = readerCounterFurigana;
    readerNameFuriganaRef.current = readerNameFurigana;
    readerBookmarkHighlightsRef.current = readerBookmarkHighlights;
    furiganaRuleLevelsRef.current = furiganaRuleLevels;
    pageAnimationsRef.current = pageAnimations;
    isDarkRef.current = isDark;
    dictDbRef.current = dictDb;
    extendedDbRef.current = extendedDb;
    bookSourceRef.current = bookSource;
  }, [
    bookSource,
    dictDb,
    extendedDb,
    furiganaRuleLevels,
    isDark,
    pageAnimations,
    readerBookmarkHighlights,
    readerCounterFurigana,
    readerNameFurigana,
    sourceFuriganaEnabled,
  ]);

  useEffect(() => {
    prepareWordCosts();
  }, []);

  useEffect(() => {
    bookmarkMembershipRef.current = bookmarks ?? null;
  }, [bookmarks]);

  /**
   * A different book is a different set of pins, and the sheet was asking about
   * a run in the one before it. Leaving either in place writes the next choice
   * to the wrong book.
   */
  useEffect(() => {
    furiganaPinRequestRef.current++;
    setFuriganaPinTarget(null);
    furiganaPinsRef.current = new Map();
    setFuriganaPinsKey("");
  }, [bookId]);

  const clearPendingTapTooltipTimer = useCallback(() => {
    if (pendingTapTooltipTimerRef.current) {
      clearTimeout(pendingTapTooltipTimerRef.current);
      pendingTapTooltipTimerRef.current = null;
    }
  }, []);

  const clearPendingTapTooltip = useCallback(() => {
    clearPendingTapTooltipTimer();
    pendingTapTooltipRef.current = null;
  }, [clearPendingTapTooltipTimer]);

  const scheduleTapTooltipFallback = useCallback(
    (placement: { placementId: number; text: string; x: number; y: number }) => {
      clearPendingTapTooltipTimer();
      pendingTapTooltipRef.current = placement;
      // Tap lookup may expand to a larger lexical match; prefer adjusted bounds, but do not hang forever.
      pendingTapTooltipTimerRef.current = setTimeout(() => {
        pendingTapTooltipTimerRef.current = null;
        if (highlightPlacementRequestRef.current !== placement.placementId) return;
        setCopyTooltip((prev) => prev ?? { text: placement.text, x: placement.x, y: placement.y });
      }, TAP_TOOLTIP_FALLBACK_MS);
    },
    [clearPendingTapTooltipTimer],
  );

  /**
   * Offer the bookmarked words that sit inside the span a tap resolved.
   *
   * Tapping takes the longest match and highlighting marks the smallest, so
   * the two routinely name different words on the same characters: the page
   * says 励み, the tap answers the noun 励み, and the bookmark is the verb
   * 励む. Each one becomes another word in the lookup, which the popup
   * already renders as a row to choose from.
   *
   * It runs after the results are shown, so a tap never waits on it.
   */
  const appendBookmarkedWordsInSpan = useCallback(
    async (
      placementId: number,
      tapOffset: number,
      results: LookupResult[],
      run: string | null,
      runOffset: number | null,
    ) => {
      const top = results[0];
      if (!dictDb || !top) return;
      // Without the run there is nowhere to look the placement up, and a tap
      // that landed on no Japanese character has no bookmark under it anyway.
      if (run === null || runOffset === null) return;
      const placements = await bookmarkPlacementsRef.current;
      if (placements.length === 0) return;

      // The tap reports offsets in its own clipped window; the placements are
      // offsets in the run. The tapped character is the fixed point of both.
      const start = (top.matchStart ?? tapOffset) - tapOffset + runOffset;
      // A run ends at the first mark, and a word can go on behind one. Nothing
      // painted outside the run belongs to this word.
      if (start < 0 || start + top.matchedText.length > run.length) return;
      const contained = bookmarksInsideSpan(run, start, start + top.matchedText.length, placements);
      if (contained.length === 0) return;

      const alreadyShown = new Set(results.flatMap((result) => result.entries.map((e) => e.id)));
      const extra: LookupResult[] = [];
      for (const bookmark of contained) {
        const wanted = bookmark.entryIds.filter((id) => !alreadyShown.has(id));
        if (wanted.length === 0) continue;
        const entries = await lookupEntriesByIds(dictDb, wanted);
        if (entries.length === 0) continue;
        for (const entry of entries) alreadyShown.add(entry.id);
        // Labelled with the dictionary form, not the page's spelling: 励む is
        // the word asked for, and two pills both reading 励み say nothing.
        extra.push({
          matchedText: bookmark.word,
          entries,
          deinflectReasons: bookmark.reasons,
          lookupKind: "word",
        });
      }
      if (extra.length === 0) return;
      if (highlightPlacementRequestRef.current !== placementId) return;
      setLookupResults((prev) => [...prev, ...extra]);
    },
    [dictDb],
  );

  useEffect(() => {
    lookupModeRef.current = lookupMode;
  }, [lookupMode]);

  useEffect(() => {
    fontSizeRef.current = fontSize;
  }, [fontSize]);

  useEffect(() => {
    htmlRef.current = html;
  }, [html]);

  useEffect(() => {
    if (readerBookmarkHighlights && !bookmarks) {
      warnOnce(
        "missing-bookmarks",
        "Bookmark highlighting requested, but no bookmark membership was provided. Disabling bookmark highlights.",
        onMissingCapabilityWarning,
      );
    }
    if (readerNameFurigana && !extendedDb) {
      warnOnce(
        "missing-names",
        "Name furigana requested, but no extended dictionary backend was provided. Name furigana will be disabled.",
        onMissingCapabilityWarning,
      );
    }
    if (readerCounterFurigana && !extendedDb) {
      warnOnce(
        "missing-counters",
        "Counter furigana requested, but no extended dictionary backend was provided. Counter furigana will be disabled.",
        onMissingCapabilityWarning,
      );
    }
  }, [
    bookmarks,
    extendedDb,
    onMissingCapabilityWarning,
    readerBookmarkHighlights,
    readerCounterFurigana,
    readerNameFurigana,
  ]);

  const getRuleLevelsCacheKey = useCallback(
    (ruleLevels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>) =>
      JSON.stringify(ruleLevels),
    [],
  );

  const getCurrentTransformSettingsSnapshot = useCallback(
    (source: ReaderBookSourceKind, rawContent: string): ReaderTransformSettingsSnapshot => ({
      sourceFuriganaEnabled,
      readerCounterFurigana,
      readerNameFurigana,
      furiganaRuleLevelsKey: getRuleLevelsCacheKey(furiganaRuleLevels),
      furiganaPinsKey,
      ...getReadingSources(
        { dictDb, extendedDb },
        source,
        rawContent,
        readerNameFurigana,
        readerCounterFurigana,
        furiganaRuleLevels,
      ),
    }),
    [
      dictDb,
      extendedDb,
      furiganaPinsKey,
      furiganaRuleLevels,
      getRuleLevelsCacheKey,
      readerCounterFurigana,
      readerNameFurigana,
      sourceFuriganaEnabled,
    ],
  );

  const setCachedHtml = useCallback((cache: Map<string, string>, key: string, nextHtml: string) => {
    cache.delete(key);
    cache.set(key, nextHtml);
    while (cache.size > SLICE_RENDER_CACHE_LIMIT) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey == null) break;
      cache.delete(oldestKey);
    }
  }, []);

  const clearFuriganaCaches = useCallback(() => {
    furiganaEpochRef.current++;
    furiganaSliceHtmlCacheRef.current.clear();
    furiganaEntryCacheRef.current.clear();
  }, []);

  const clearBaseAndTransformCaches = useCallback(() => {
    baseSliceHtmlCacheRef.current.clear();
    clearFuriganaCaches();
  }, [clearFuriganaCaches]);

  const beginReaderLoad = useCallback((stages: ReaderLoadStage[]) => {
    if (readerLoadDismissTimerRef.current) {
      clearTimeout(readerLoadDismissTimerRef.current);
      readerLoadDismissTimerRef.current = null;
    }
    const token = ++readerLoadTokenRef.current;
    const firstStage = stages[0] ?? "preparing";
    const meta = READER_LOAD_STAGE_META[firstStage];
    setLoadingState({
      runId: token,
      visible: true,
      title: meta.title,
      detail: meta.detail,
      currentStep: 1,
      totalSteps: stages.length,
      stepDurationMs: READER_LOAD_STEP_DURATION_MS,
    });
    return { token, stages };
  }, []);

  const updateReaderLoadStage = useCallback(
    (token: number, stages: ReaderLoadStage[], stage: ReaderLoadStage) => {
      if (readerLoadTokenRef.current !== token) return;
      const stageIndex = stages.indexOf(stage);
      if (stageIndex < 0) return;
      const meta = READER_LOAD_STAGE_META[stage];
      const nextStep = stageIndex + 1;
      setLoadingState((prev) => ({
        ...prev,
        visible: true,
        title: meta.title,
        detail: meta.detail,
        currentStep: Math.max(prev.currentStep, nextStep),
        totalSteps: stages.length,
        stepDurationMs: READER_LOAD_STEP_DURATION_MS,
      }));
    },
    [],
  );

  const finishReaderLoad = useCallback((token: number, stages: ReaderLoadStage[]) => {
    if (readerLoadTokenRef.current !== token) return;
    setLoadingState((prev) => ({
      ...prev,
      runId: token,
      visible: true,
      currentStep: stages.length,
      totalSteps: stages.length,
      stepDurationMs: READER_LOAD_STEP_DURATION_MS,
    }));
    if (readerLoadDismissTimerRef.current) clearTimeout(readerLoadDismissTimerRef.current);
    readerLoadDismissTimerRef.current = setTimeout(() => {
      if (readerLoadTokenRef.current !== token) return;
      setLoadingState((prev) => ({ ...prev, visible: false }));
      readerLoadDismissTimerRef.current = null;
    }, READER_LOAD_DISMISS_DELAY_MS);
  }, []);

  const syncBookmarkHighlights = useCallback(
    (contentHtml = htmlOf(sliceRef.current)) => {
      const token = ++bookmarkHighlightRequestRef.current;
      const isWanted = () => bookmarkHighlightRequestRef.current === token;
      const find = async (): Promise<BookmarkPlacements[]> => {
        const enabled = readerBookmarkHighlightsRef.current;
        const membership = bookmarkMembershipRef.current;
        const version = enabled && membership ? membership.version : "";

        if (!enabled || !dictDb || !membership || !contentHtml) {
          readerViewRef.current?.postMessage(
            JSON.stringify({ type: "setBookmarkHighlights", version, runs: [] }),
          );
          return [];
        }

        // One at a time, also of text that is not wanted any more: the next one goes on from it, where
        // quick page turns would else begin it anew each time.
        await bookmarkAnalysisRunRef.current.catch(() => {});
        if (!isWanted()) return bookmarkPlacementsRef.current;
        const cached = bookmarkAnalysisRef.current;
        const earlier = cached?.dictDb === dictDb ? cached : null;
        let analysis = earlier?.analysis;
        if (!analysis || earlier?.html !== contentHtml) {
          const run = analysePage(dictDb, contentHtml, analysis);
          bookmarkAnalysisRunRef.current = run;
          analysis = await run;
          bookmarkAnalysisRef.current = { html: contentHtml, dictDb, analysis };
        }
        if (!isWanted()) return bookmarkPlacementsRef.current;

        const placements = matchPage(analysis, membership);
        const runs = placements.map(({ run, spans }) => ({ run, spans }));
        readerViewRef.current?.postMessage(
          JSON.stringify({ type: "setBookmarkHighlights", version, runs }),
        );
        return placements;
      };
      // At once, so that no tap is answered from the slice that just left.
      bookmarkPlacementsRef.current = find();
      return bookmarkPlacementsRef.current;
    },
    [dictDb],
  );

  const getBaseSliceHtml = useCallback(
    ({
      sliceText,
      startChar,
      charCount,
      format,
    }: {
      sliceText: string;
      startChar: number;
      charCount: number;
      format: TextFormat;
    }) => {
      const cacheKey = [startChar, charCount].join(":");
      const cachedHtml = baseSliceHtmlCacheRef.current.get(cacheKey);
      if (cachedHtml != null) {
        setCachedHtml(baseSliceHtmlCacheRef.current, cacheKey, cachedHtml);
        return { cacheKey, html: cachedHtml };
      }

      const nextHtml = bookTextToHtml(sliceText, format);
      setCachedHtml(baseSliceHtmlCacheRef.current, cacheKey, nextHtml);
      return { cacheKey, html: nextHtml };
    },
    [setCachedHtml],
  );

  const getFuriganaSliceHtml = useCallback(
    async ({
      baseHtml,
      baseCacheKey,
      format,
      hasFuri,
      sourceDefault,
      ruleLevels,
      includeCounters,
      includeNames,
      onStage,
    }: {
      baseHtml: string;
      baseCacheKey: string;
      format: TextFormat;
      hasFuri: boolean;
      sourceDefault: boolean;
      ruleLevels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>;
      includeCounters: boolean;
      includeNames: boolean;
      onStage?: (stage: ReaderLoadStage) => void;
    }) => {
      const cacheKey = [
        baseCacheKey,
        hasFuri ? 1 : 0,
        sourceDefault ? 1 : 0,
        includeCounters ? 1 : 0,
        includeNames ? 1 : 0,
        getRuleLevelsCacheKey(ruleLevels),
        // Without this a pinned page keeps serving the reading it had.
        furiganaPinsKey,
      ].join(":");
      const cachedHtml = furiganaSliceHtmlCacheRef.current.get(cacheKey);
      if (cachedHtml != null) {
        setCachedHtml(furiganaSliceHtmlCacheRef.current, cacheKey, cachedHtml);
        return { cacheKey, html: cachedHtml };
      }

      const epoch = furiganaEpochRef.current;
      let sliceHtml = format !== "plain" && !sourceDefault ? stripRubyTags(baseHtml) : baseHtml;
      const pins = furiganaPinsRef.current;
      // Aozora's own ruby is generated before this runs, so a pin on one of
      // its words is applied to the ruby rather than to the text under it.
      if (pins.size > 0) sliceHtml = applyFuriganaPinsToSourceRuby(sliceHtml, pins);
      if (kanjiSetRef.current && dictDb) {
        onStage?.("generatingFurigana");
        const surfaces = extractSurfacesFromHtml(sliceHtml, kanjiSetRef.current);
        // A slice with a pin but nothing extractable — a page of kana around
        // one pinned run — still has to be painted.
        if (surfaces.length > 0 || pins.size > 0) {
          const cache = furiganaEntryCacheRef.current;
          const resolverCacheKey = `${includeNames ? 1 : 0}:${includeCounters ? 1 : 0}`;
          // Read before the await: the cache may belong to another database after it.
          const fMap = new Map<string, FuriganaEntry>();
          const missing: string[] = [];
          for (const surface of surfaces) {
            const cached = cache.get(`${resolverCacheKey}:${surface}`);
            if (cached) fMap.set(surface, cached);
            else if (cached === undefined) missing.push(surface);
          }
          if (missing.length > 0) {
            const fetched = await resolveFuriganaBatch(missing, dictDb, extendedDb, {
              includeNames,
              includeCounters,
            });
            const current = epoch === furiganaEpochRef.current;
            for (const surface of missing) {
              const entry = fetched[surface] ?? null;
              if (entry) fMap.set(surface, entry);
              if (current) cache.set(`${resolverCacheKey}:${surface}`, entry);
            }
          }
          sliceHtml = applyFuriganaToHtml(sliceHtml, fMap, kanjiSetRef.current, {
            sourceDefault,
            showCounters: includeCounters,
            showNames: includeNames,
            ruleLevels,
            pins,
          });
        }
        sliceHtml = injectRubySpacers(sliceHtml);
      } else if (pins.size > 0) {
        // No dictionary furigana is active at all, but a pin is still a
        // reading the user asked for.
        sliceHtml = applyFuriganaToHtml(
          !hasFuri && format !== "plain" ? stripRubyTags(sliceHtml) : sliceHtml,
          new Map(),
          { all: true, chars: new Set() },
          {
            sourceDefault,
            showCounters: includeCounters,
            showNames: includeNames,
            ruleLevels,
            pins,
          },
        );
        sliceHtml = injectRubySpacers(sliceHtml);
      } else if (!hasFuri && format !== "plain") {
        sliceHtml = stripRubyTags(sliceHtml);
      }

      if (epoch === furiganaEpochRef.current) {
        setCachedHtml(furiganaSliceHtmlCacheRef.current, cacheKey, sliceHtml);
      }
      return { cacheKey, html: sliceHtml };
    },
    [dictDb, extendedDb, furiganaPinsKey, getRuleLevelsCacheKey, setCachedHtml],
  );

  const renderSliceHtml = useCallback(
    async ({
      sliceText,
      startChar,
      charCount,
      format,
      hasFuri,
      sourceDefault,
      ruleLevels,
      includeCounters,
      includeNames,
      onStage,
    }: {
      sliceText: string;
      startChar: number;
      charCount: number;
      format: BookFormat;
      hasFuri: boolean;
      sourceDefault: boolean;
      ruleLevels: Record<ReaderFuriganaRule, Record<FuriganaMatchLevel, boolean>>;
      includeCounters: boolean;
      includeNames: boolean;
      onStage?: (stage: ReaderLoadStage) => void;
    }) => {
      if (format === "html") {
        // No dictionary is asked for it. A pin is put on the book's own ruby before the rest of
        // that is taken away: it shows with all furigana off.
        const showsOwn = hasFuriganaActive(
          sourceDefault,
          includeNames,
          includeCounters,
          ruleLevels,
          true,
        );
        return applyFuriganaPinsToSourceRuby(sliceText, furiganaPinsRef.current, showsOwn);
      }
      const baseSlice = getBaseSliceHtml({ sliceText, startChar, charCount, format });
      const furiganaSlice = await getFuriganaSliceHtml({
        baseHtml: baseSlice.html,
        baseCacheKey: baseSlice.cacheKey,
        format,
        hasFuri,
        sourceDefault,
        ruleLevels,
        includeCounters,
        includeNames,
        onStage,
      });
      return furiganaSlice.html;
    },
    [getBaseSliceHtml, getFuriganaSliceHtml],
  );

  /**
   * Write a pin and repaint.
   *
   * The ref is what the renderer reads and the key is what tells the
   * re-transform effect that the furigana changed; both move together or the
   * page keeps the reading it had.
   */
  const applyPinChange = useCallback(
    async (change: (pins: Map<string, string>) => void | Promise<void>) => {
      const next = new Map(furiganaPinsRef.current);
      await change(next);
      furiganaPinsRef.current = next;
      setFuriganaPinsKey(furiganaPinsCacheKey(next));
      setFuriganaPinTarget((prev) =>
        prev ? { ...prev, pinnedReading: next.get(prev.run) ?? null } : prev,
      );
    },
    [],
  );

  const setFuriganaPin = useCallback(
    async (surface: string, reading: string) => {
      if (!furiganaPins || !bookId || surface.length === 0) return;
      // Store first. A rejection here must leave the page as it was, rather
      // than painting a reading nothing remembers.
      await furiganaPins.set(bookId, surface, reading);
      await applyPinChange((pins) => {
        pins.set(surface, reading);
      });
    },
    [applyPinChange, bookId, furiganaPins],
  );

  const clearFuriganaPin = useCallback(
    async (surface: string) => {
      if (!furiganaPins || !bookId || surface.length === 0) return;
      await furiganaPins.clear(bookId, surface);
      await applyPinChange((pins) => {
        pins.delete(surface);
      });
    },
    [applyPinChange, bookId, furiganaPins],
  );

  const clearAllFuriganaPins = useCallback(async () => {
    if (!furiganaPins || !bookId) return;
    await furiganaPins.clearAll(bookId);
    await applyPinChange((pins) => {
      pins.clear();
    });
  }, [applyPinChange, bookId, furiganaPins]);

  const closeFuriganaPinSheet = useCallback(() => {
    furiganaPinRequestRef.current++;
    setFuriganaPinTarget(null);
    // The press painted the run it was asking about. Nothing else clears it.
    readerViewRef.current?.postMessage(JSON.stringify({ type: "clearHighlight" }));
  }, []);

  /**
   * A long press asked what this run should read as. Open the sheet at once —
   * the gesture has to feel like it did something — and fill it when the
   * dictionaries answer.
   */
  const openFuriganaPinSheet = useCallback(
    async (run: string, currentReading: string) => {
      if (!furiganaPins || !dictDb || run.length === 0) return;
      // Claims the highlight: a tap lookup still resolving must not refine it.
      highlightPlacementRequestRef.current++;
      const requestId = ++furiganaPinRequestRef.current;
      const pinned = furiganaPinsRef.current.get(run);
      setFuriganaPinTarget({
        run,
        candidates: null,
        pinnedReading: pinned ?? null,
      });
      const candidates = await furiganaReadingCandidates(run, dictDb, extendedDb, {
        currentReading: currentReading.length > 0 ? currentReading : null,
      }).catch((err) => {
        console.warn("[reader] could not look up the readings", err);
        return null;
      });
      if (requestId !== furiganaPinRequestRef.current) return;
      if (!candidates) {
        closeFuriganaPinSheet();
        lookupRef.current++;
        setLookupResults([]);
        setLookupLoading(false);
        setLookupError("The readings could not be loaded. Please try again.");
        setShowLookupPopup(true);
        return;
      }
      setFuriganaPinTarget((prev) => (prev && prev.run === run ? { ...prev, candidates } : prev));
    },
    [closeFuriganaPinSheet, dictDb, extendedDb, furiganaPins],
  );

  const cycleLookupMode = useCallback(() => {
    setLookupMode((prev) => {
      if (prev === "auto") return "name";
      if (prev === "name") return "word";
      return extendedDb ? "auto" : "word";
    });
  }, [extendedDb]);

  useEffect(() => {
    readerViewRef.current?.postMessage(
      JSON.stringify({ type: "setPageAnimations", enabled: pageAnimations }),
    );
  }, [pageAnimations]);

  useEffect(() => {
    readerViewRef.current?.postMessage(
      JSON.stringify({ type: "setTheme", theme: getReaderThemePayload(isDark) }),
    );
  }, [isDark]);

  const isPartFailureToldRef = useRef(false);
  const onPartFailedRef = useRef(onPartFailed);
  useEffect(() => {
    onPartFailedRef.current = onPartFailed;
    return () => {
      // Nobody waits for it in a book that is closed.
      onPartFailedRef.current = undefined;
    };
  }, [onPartFailed]);
  /** Only where a press had no effect: parts are asked for before they are needed, and then again. */
  const tellPartFailed = useCallback(
    ({ turnAwaited }: PageSlice, part: "next" | "previous", error: unknown) => {
      if (turnAwaited !== part || isPartFailureToldRef.current) return;
      isPartFailureToldRef.current = true;
      onPartFailedRef.current?.(part, error);
    },
    [],
  );

  const newSlice = useCallback(
    ({
      html,
      ...content
    }: Pick<PageSlice, "startChar" | "endChar" | "hasFurigana"> & { html: string }): PageSlice => {
      isPartFailureToldRef.current = false;
      return {
        ...content,
        pieces: [{ startChar: content.startChar, html }],
        id: ++lastSliceIdRef.current,
        backPrefetching: false,
        nextPrefetching: false,
        turnAwaited: null,
      };
    },
    [],
  );

  /** Load a document that boots with this slice, in place of whatever is open. */
  const openDocument = useCallback((slice: PageSlice, documentHtml: string) => {
    bootSliceRef.current = slice;
    sliceRef.current = { ...slice };
    documentReadyRef.current = false;
    reloadRef.current = null;
    setHtml(documentHtml);
    htmlRef.current = documentHtml;
  }, []);

  /**
   * Have the open document show this slice, at this position in the book. A
   * repaint does not move the page: it stays where a turn it has yet to report
   * went. If what it shows is not where the reader is, as after a restart, it goes
   * there and makes the turns it was not listened to for once more.
   */
  const postReload = useCallback(
    (slice: PageSlice, charOffset: number, { repaint = false } = {}) => {
      const isFollowed = sliceRef.current !== null;
      const keepPlace = repaint && documentReadyRef.current && isFollowed;
      const repeatTurns = repaint && documentReadyRef.current && !isFollowed;
      sliceRef.current = slice;
      const size = fontSizeRef.current;
      readerViewRef.current?.postMessage(
        JSON.stringify({
          type: "reloadContent",
          html: htmlOf(slice),
          sliceId: slice.id,
          fontSize: size,
          sliceCharOffset: slice.startChar,
          loadedEndChar: slice.endChar,
          targetLocalChar: charOffset - slice.startChar,
          keepPlace,
          repeatTurns,
          lineHeight: slice.hasFurigana ? `${size * 2}px` : `${Math.round(size * 1.5)}px`,
          hasFurigana: slice.hasFurigana,
        }),
      );
      void syncBookmarkHighlights(htmlOf(slice));
    },
    [syncBookmarkHighlights],
  );

  /** Nothing is coming to replace what a restored document booted with, so listen to that. */
  const settleForBootSlice = useCallback(() => {
    if (documentReadyRef.current && !sliceRef.current && bootSliceRef.current) {
      sliceRef.current = { ...bootSliceRef.current };
    }
  }, []);

  /** A reload failed: go on with the page as it is, and let a later change retry. */
  const abandonReload = useCallback(() => {
    appliedTransformSettingsRef.current = null;
    reloadRef.current = null;
    settleForBootSlice();
  }, [settleForBootSlice]);

  /** Without a `jumpTo`, goes where a jump still being rendered was going, or stays. */
  const reloadAtChar = useCallback(
    async ({
      jumpTo = reloadRef.current?.jumpTo ?? null,
      loadContext,
    }: {
      jumpTo?: number | null;
      loadContext?: { token: number; stages: ReaderLoadStage[] };
    } = {}) => {
      const model = modelRef.current;
      if (!model) return;
      const epoch = furiganaEpochRef.current;
      const charOffset = jumpTo ?? scrollPosRef.current;
      const reload = { jumpTo };
      reloadRef.current = reload;
      const superseded = () => epoch !== furiganaEpochRef.current || reload !== reloadRef.current;
      const currentFontSize = fontSizeRef.current;
      const format = formatRef.current;
      const bookHasSource = hasSourceFuriganaRef.current;
      const sourceDefault = sourceFuriganaEnabledRef.current;
      const showCounters = readerCounterFuriganaRef.current;
      const showNames = readerNameFuriganaRef.current;
      const ruleLevels = furiganaRuleLevelsRef.current;
      const hasFuri =
        kanjiSetRef.current != null ||
        hasFuriganaActive(
          sourceDefault,
          showNames,
          showCounters,
          ruleLevels,
          bookHasSource,
          furiganaPinsRef.current.size > 0,
        );

      const screen = Dimensions.get("window");
      const cpp = calcCharsPerPage(screen.width, screen.height, currentFontSize, hasFuri);
      const from = Math.max(0, charOffset - cpp * 10);
      const slice = sliceContent(model, from, charOffset - from + cpp * 3);
      const { charOffset: startChar, endChar } = slice;

      if (loadContext) {
        updateReaderLoadStage(loadContext.token, loadContext.stages, "generatingPages");
      }
      const sliceHtml = await renderSliceHtml({
        sliceText: slice.text,
        startChar,
        charCount: slice.text.length,
        format,
        hasFuri,
        sourceDefault,
        ruleLevels,
        includeCounters: showCounters,
        includeNames: showNames,
        onStage: loadContext
          ? (stage) => updateReaderLoadStage(loadContext.token, loadContext.stages, stage)
          : undefined,
      }).catch((error) => {
        if (!superseded()) abandonReload();
        throw error;
      });
      if (superseded()) return;
      if (jumpTo === null) {
        // A repaint follows the pages turned while it was being rendered, and is
        // rendered again if they went past what it holds.
        const reached = scrollPosRef.current;
        if (reached !== charOffset && (reached < startChar || reached >= endChar)) {
          await reloadAtChar({ loadContext });
          return;
        }
      } else {
        scrollPosRef.current = jumpTo;
        pendingReadCompleteRef.current = false;
        // Here, as a repaint can have taken the place of the way back that was pressed.
        if (leftRef.current?.charOffset === jumpTo) setLeft(null);
      }
      reloadRef.current = null;
      postReload(
        newSlice({ startChar, endChar, html: sliceHtml, hasFurigana: hasFuri }),
        scrollPosRef.current,
        { repaint: jumpTo === null },
      );
    },
    [abandonReload, newSlice, postReload, renderSliceHtml, setLeft, updateReaderLoadStage],
  );

  const flushReadingProgress = useCallback(async () => {
    // Until a book is open, where the page is says nothing about it.
    if (!bookSource || loadedBookSignatureRef.current?.bookId !== bookId) return;

    // A jump still being rendered is where the reader is going, though the page has yet to move.
    const jumpTo = reloadRef.current?.jumpTo ?? null;
    const charOffset = jumpTo ?? scrollPosRef.current;
    const readComplete = jumpTo === null && pendingReadCompleteRef.current;
    if (
      charOffset === lastPersistedCharOffsetRef.current &&
      readComplete === lastPersistedReadCompleteRef.current
    ) {
      return;
    }

    // A book opened at its end is finished without a page being turned. If that is its start
    // too, all of it was read here, which the other devices should hear.
    const isDerived =
      !wasSavedHereRef.current &&
      charOffset > 0 &&
      charOffset === lastPersistedCharOffsetRef.current;
    if (!isDerived) wasSavedHereRef.current = true;
    await bookSource.saveProgress({
      bookId,
      charOffset,
      readComplete,
      totalChars: totalCharsRef.current,
      ...(isDerived && { isDerived }),
    });
    lastPersistedCharOffsetRef.current = charOffset;
    lastPersistedReadCompleteRef.current = readComplete;
  }, [bookId, bookSource]);

  const scheduleReadingProgressFlush = useCallback(
    (immediate = false) => {
      if (progressFlushTimerRef.current) {
        // The save that is due takes the place as it is by then.
        if (!immediate) return;
        clearTimeout(progressFlushTimerRef.current);
        progressFlushTimerRef.current = null;
      }
      const flush = () => {
        progressFlushTimerRef.current = null;
        void flushReadingProgress();
        // A jump saved before it lands may still fail, so save again after it.
        if (reloadRef.current?.jumpTo != null) {
          progressFlushTimerRef.current = setTimeout(flush, READ_PROGRESS_FLUSH_MS);
        }
      };
      if (immediate) flush();
      else progressFlushTimerRef.current = setTimeout(flush, READ_PROGRESS_FLUSH_MS);
    },
    [flushReadingProgress],
  );

  useEffect(() => {
    return () => {
      if (readerLoadDismissTimerRef.current) clearTimeout(readerLoadDismissTimerRef.current);
      if (progressFlushTimerRef.current) clearTimeout(progressFlushTimerRef.current);
      if (pendingTapTooltipTimerRef.current) clearTimeout(pendingTapTooltipTimerRef.current);
    };
  }, []);

  // On web this is a tab that is hidden, also as it closes. That is too late for a write of
  // several steps, so there the timer has to have saved the place.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") scheduleReadingProgressFlush(true);
    });
    return () => subscription.remove();
  }, [scheduleReadingProgressFlush]);

  useEffect(() => {
    if (!bookId || !bookSource) return;
    const isOpen = (rawContent: string) =>
      htmlRef.current !== null &&
      loadedBookSignatureRef.current?.bookId === bookId &&
      loadedBookSignatureRef.current.rawContent === rawContent;
    /** Where the page is, or null if that is still to be saved. */
    const savedPlace = () =>
      reloadRef.current?.jumpTo == null &&
      scrollPosRef.current === lastPersistedCharOffsetRef.current
        ? scrollPosRef.current
        : null;
    (async () => {
      let load: { token: number; stages: ReaderLoadStage[] } | null = null;
      try {
        const openBefore = loadedBookSignatureRef.current;
        const placeBefore = savedPlace();
        const nextBook = await bookSource.loadBook(bookId);
        if (bookSourceRef.current !== bookSource) return;
        if (!nextBook || !nextBook.rawContent) {
          setMissingBook(true);
          setBook(null);
          setHtml(null);
          htmlRef.current = null;
          loadedBookSignatureRef.current = null;
          return;
        }

        const rawContent = nextBook.rawContent;
        /** The page is where it was saved before the row was read, so nothing here is newer. */
        const isAtRest = () => placeBefore !== null && savedPlace() === placeBefore;
        const wasReadElsewhere = isAtRest() && nextBook.charOffset !== placeBefore;
        if (isOpen(rawContent) && !wasReadElsewhere) {
          setMissingBook(false);
          setBook(nextBook);
          // The font size stays the one the page is laid out in, and what was last saved stays too.
          return;
        }

        // This effect re-runs while a book opens. A run gives way to a newer DB, to a run
        // that finished first, whose page may already be being read, and to a page turned in
        // the book that was open before.
        const overtaken = () =>
          bookSourceRef.current !== bookSource ||
          dictDbRef.current !== dictDb ||
          extendedDbRef.current !== extendedDb ||
          (isOpen(rawContent) && (loadedBookSignatureRef.current !== openBefore || !isAtRest()));

        setMissingBook(false);
        setBook(nextBook);
        // One that is open already keeps the size its page has.
        if (!isOpen(rawContent)) {
          fontSizeRef.current = nextBook.fontSize;
          setFontSize(nextBook.fontSize);
        }

        // Before the first render: a page painted without them would have to
        // be thrown away and painted again.
        const pins = (await furiganaPins?.list(bookId)) ?? new Map<string, string>();
        if (overtaken()) return;
        furiganaPinsRef.current = pins;
        const pinsKey = furiganaPinsCacheKey(pins);
        setFuriganaPinsKey(pinsKey);

        clearBaseAndTransformCaches();
        const sourceDefault = sourceFuriganaEnabledRef.current;
        const showNames = readerNameFuriganaRef.current;
        const showCounters = readerCounterFuriganaRef.current;
        const ruleLevels = furiganaRuleLevelsRef.current;
        const currentPageAnimations = pageAnimationsRef.current;
        const currentIsDark = isDarkRef.current;
        const hasRubyTags = shipsOwnRuby(nextBook.source, rawContent);
        const transformSnapshot: ReaderTransformSettingsSnapshot = {
          sourceFuriganaEnabled: sourceDefault,
          readerCounterFurigana: showCounters,
          readerNameFurigana: showNames,
          furiganaRuleLevelsKey: getRuleLevelsCacheKey(ruleLevels),
          furiganaPinsKey: pinsKey,
          ...getReadingSources(
            { dictDb, extendedDb },
            nextBook.source,
            rawContent,
            showNames,
            showCounters,
            ruleLevels,
          ),
        };

        load = beginReaderLoad(
          buildReaderLoadSequence({
            needsParsing: !hasRubyTags,
            needsFurigana:
              !hasRubyTags &&
              hasInjectedFuriganaActive(showNames, showCounters, ruleLevels, pins.size > 0),
          }),
        );
        const activeLoad = load;
        const saveConvertedPlace = async (charOffset: number, totalChars: number) => {
          if (nextBook.totalChars === totalChars && nextBook.charOffset === charOffset) return;
          await bookSource.saveProgress({ bookId, charOffset, totalChars, isDerived: true });
        };
        // Only with the document that shows it: until then the place is that of the page before.
        const takePlace = (charOffset: number, totalChars: number) => {
          setLeft(null);
          finishedAtRef.current = null;
          setTimesPastEnd(0);
          scrollPosRef.current = charOffset;
          totalCharsRef.current = totalChars;
          wasSavedHereRef.current = false;
          lastPersistedCharOffsetRef.current = charOffset;
          lastPersistedReadCompleteRef.current = !!nextBook.readComplete;
          pendingReadCompleteRef.current = !!nextBook.readComplete;
          loadedBookSignatureRef.current = { bookId, rawContent };
        };

        updateReaderLoadStage(activeLoad.token, activeLoad.stages, "parsing");
        const model = parseStoredBook(nextBook.source, rawContent);
        const { format } = model;
        const hasSource = format === "html" || hasReadings(model.rawText, format);
        hasSourceFuriganaRef.current = hasSource;
        setHasSourceFurigana(hasSource);

        const screen = Dimensions.get("window");
        const hasFuri = hasFuriganaActive(
          sourceDefault,
          showNames,
          showCounters,
          ruleLevels,
          hasSource,
          pins.size > 0,
        );
        const cpp = calcCharsPerPage(screen.width, screen.height, fontSizeRef.current, hasFuri);

        const charOffset = placeNow(model, nextBook.source, rawContent, nextBook, cpp * 10);
        const from = Math.max(0, charOffset - cpp * 10);
        const slice = sliceContent(model, from, charOffset - from + cpp * 3);
        const { charOffset: startChar, endChar } = slice;
        const targetLocalChar = charOffset - startChar;

        modelRef.current = model;
        formatRef.current = format;

        if (
          !dictDb &&
          !hasRubyTags &&
          hasInjectedFuriganaActive(showNames, showCounters, ruleLevels, false)
        ) {
          warnOnce(
            "missing-dictdb-furigana",
            "Injected furigana requested, but no dictionary backend was provided. Reader will render without injected furigana.",
            onMissingCapabilityWarning,
          );
        }

        const readingDb = transformSnapshot.dictDb;
        const injectedFuriganaSet = readingDb
          ? await buildInjectedFuriganaKanjiSet(readingDb, ruleLevels, showNames, showCounters)
          : null;
        if (overtaken()) return;
        kanjiSetRef.current = injectedFuriganaSet;
        furiganaEntryCacheRef.current.clear();
        updateReaderLoadStage(activeLoad.token, activeLoad.stages, "generatingPages");
        const sliceHtml = await renderSliceHtml({
          sliceText: slice.text,
          startChar,
          charCount: slice.text.length,
          format,
          hasFuri,
          sourceDefault,
          ruleLevels,
          includeCounters: showCounters,
          includeNames: showNames,
          onStage: (stage) => updateReaderLoadStage(activeLoad.token, activeLoad.stages, stage),
        });
        if (overtaken()) return;
        await saveConvertedPlace(charOffset, model.totalChars);
        if (overtaken()) return;
        const bootSlice = newSlice({ startChar, endChar, html: sliceHtml, hasFurigana: hasFuri });

        const readerHtml = generateReaderHtml(sliceHtml, {
          fontSize: fontSizeRef.current,
          isDark: currentIsDark,
          targetLocalChar,
          sliceId: bootSlice.id,
          sliceCharOffset: startChar,
          loadedEndChar: endChar,
          totalChars: model.totalChars,
          hasFurigana: hasFuri,
          pageAnimations: currentPageAnimations,
        });
        // The document reports its position only once it has laid itself out.
        takePlace(charOffset, model.totalChars);
        appliedTransformSettingsRef.current = transformSnapshot;
        openDocument(bootSlice, readerHtml);

        await bookSource.markOpened?.(bookId);
      } finally {
        if (load) finishReaderLoad(load.token, load.stages);
      }
    })();
  }, [
    beginReaderLoad,
    bookId,
    bookSource,
    clearBaseAndTransformCaches,
    dictDb,
    extendedDb,
    setLeft,
    finishReaderLoad,
    furiganaPins,
    getRuleLevelsCacheKey,
    newSlice,
    onMissingCapabilityWarning,
    openDocument,
    renderSliceHtml,
    updateReaderLoadStage,
  ]);

  useEffect(() => {
    if (!book || !book.rawContent || html === null) return;
    const rawContent = book.rawContent;
    const nextSnapshot = getCurrentTransformSettingsSnapshot(book.source, rawContent);
    const previousSnapshot = appliedTransformSettingsRef.current;
    if (transformSettingsSnapshotsEqual(previousSnapshot, nextSnapshot)) return;

    // Claimed before the work, so that re-running this effect meanwhile neither
    // repeats it nor mistakes the page for the one it is replacing.
    appliedTransformSettingsRef.current = nextSnapshot;
    (async () => {
      const load = beginReaderLoad(
        buildReaderLoadSequence({
          needsParsing: !shipsOwnRuby(book.source, rawContent),
          needsFurigana: true,
        }),
      );
      try {
        if (!modelRef.current) return;
        clearFuriganaCaches();
        const epoch = furiganaEpochRef.current;
        const readingDb = nextSnapshot.dictDb;
        const kanjiSet = readingDb
          ? await buildInjectedFuriganaKanjiSet(
              readingDb,
              furiganaRuleLevels,
              readerNameFurigana,
              readerCounterFurigana,
            ).catch((error) => {
              if (epoch === furiganaEpochRef.current) abandonReload();
              throw error;
            })
          : null;
        if (epoch !== furiganaEpochRef.current) return;
        kanjiSetRef.current = kanjiSet;
        // Again, for whatever was rendered from the previous set meanwhile.
        clearFuriganaCaches();

        await reloadAtChar({ loadContext: load });
      } finally {
        finishReaderLoad(load.token, load.stages);
      }
    })();
  }, [
    abandonReload,
    beginReaderLoad,
    book,
    clearFuriganaCaches,
    dictDb,
    finishReaderLoad,
    getCurrentTransformSettingsSnapshot,
    html,
    newSlice,
    postReload,
    reloadAtChar,
    furiganaRuleLevels,
    readerCounterFurigana,
    readerNameFurigana,
    sourceFuriganaEnabled,
    updateReaderLoadStage,
  ]);

  useEffect(() => {
    if (html === null) return;
    void syncBookmarkHighlights();
  }, [bookmarks?.version, html, readerBookmarkHighlights, syncBookmarkHighlights]);

  useEffect(() => {
    return () => void flushReadingProgress();
  }, [flushReadingProgress]);

  // After that last save, as a jump still being rendered can fail later and be saved again.
  useEffect(() => {
    return () => {
      loadedBookSignatureRef.current = null;
    };
  }, []);

  const closeLookupPopup = useCallback(() => {
    highlightPlacementRequestRef.current += 1;
    clearPendingTapTooltip();
    setShowLookupPopup(false);
    setLookupResults([]);
    setLookupLoading(false);
    setLookupError(null);
    setCopyTooltip(null);
    setCopied(false);
    readerViewRef.current?.postMessage(JSON.stringify({ type: "clearHighlight" }));
    readerViewRef.current?.focus();
  }, [clearPendingTapTooltip]);

  /** The text of the book around `place`, where the tapped `line` is. Asked only where a name may be a person. */
  const textNearTap = useCallback((line: string, place: number): string => {
    const model = modelRef.current;
    if (!model || !sliceRef.current) return "";
    // Twice as far, as a place also counts what is no text, such as line breaks in markup.
    const reach = line.length + 2 * NEAR;
    const from = Math.max(0, place - reach);
    const { text, charOffset } = sliceContent(model, from, place + reach - from);
    const format = formatRef.current;
    const shown = shownText(format === "html" ? text : bookTextToHtml(text, format));
    return textAround(shown, line, place - charOffset);
  }, []);

  const [pageWords, setPageWords] = useState<ReaderPageWords | null>(null);
  /** Another one for each list, so that what was asked for an earlier one does not fill it. */
  const pageWordsRequestRef = useRef(0);
  const pageTextTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(pageTextTimerRef.current), []);

  const openPageWords = useCallback(() => {
    const request = ++pageWordsRequestRef.current;
    setPageWords({ status: "loading" });
    clearTimeout(pageTextTimerRef.current);
    pageTextTimerRef.current = setTimeout(
      () => setPageWords((list) => list && { status: "failed" }),
      PAGE_TEXT_TIMEOUT_MS,
    );
    readerViewRef.current?.postMessage(JSON.stringify({ type: "readPage", request }));
  }, []);

  const closePageWords = useCallback(() => {
    pageWordsRequestRef.current++;
    clearTimeout(pageTextTimerRef.current);
    setPageWords(null);
  }, []);

  const tapPageWord = useCallback(({ place, offset }: ReaderPageWord) => {
    readerViewRef.current?.postMessage(JSON.stringify({ type: "tapWord", place, offset }));
  }, []);

  const handleMessage = useCallback(
    async (data: string) => {
      /** Once a popup waits for what is looked up. */
      let endLookup = () => {};
      try {
        const msg = JSON.parse(data);

        if (msg.type === "highlightBounds") {
          if (msg.placementId !== highlightPlacementRequestRef.current) return;
          if (typeof msg.selectionX !== "number" || typeof msg.selectionTop !== "number") return;
          const pending = pendingTapTooltipRef.current;
          const pendingText =
            pending && pending.placementId === msg.placementId ? pending.text : null;
          clearPendingTapTooltipTimer();
          setCopyTooltip((prev) => {
            const text = prev?.text ?? pendingText;
            if (!text) return prev;
            return { text, x: msg.selectionX, y: msg.selectionTop };
          });
          pendingTapTooltipRef.current = null;
          return;
        }

        if (msg.type === "tap" || msg.type === "selection") {
          const text = msg.text as string;
          if (!text || text.length === 0) return;
          const placementId = highlightPlacementRequestRef.current + 1;
          highlightPlacementRequestRef.current = placementId;
          clearPendingTapTooltip();

          const currentLookupMode = lookupModeRef.current;
          const isNameMode = currentLookupMode === "name";
          const isAutoMode = currentLookupMode === "auto";

          if (isNameMode && !extendedDb) return;
          if ((currentLookupMode === "word" || isAutoMode) && !dictDb) return;

          const lookup = ++lookupRef.current;
          endLookup = () => {
            // Another tap has taken its place.
            if (lookupRef.current !== lookup) return;
            setLookupResults([]);
            setLookupLoading(false);
            setLookupError("The look-up failed. Please try again.");
          };
          setLookupResults([]);
          setLookupLoading(true);
          setLookupError(null);
          setLookupQuery(text);
          setShowLookupPopup(true);
          setCopyTooltip(null);
          setCopied(false);

          if (msg.type === "selection") {
            setCopyTooltip({
              text,
              x: msg.selectionX ?? msg.startX ?? 0,
              y: msg.selectionTop ?? msg.startY ?? 0,
            });
            let found = 0;
            if (isNameMode) {
              const names = await nameLookup(text, extendedDb!);
              found = names.length;
              setLookupResults(names);
            } else if (isAutoMode) {
              const line = (msg.prefix || "") + text + (msg.suffix || "");
              const results = await autoSelectionLookup(text, dictDb!, extendedDb, {
                prefix: msg.prefix || "",
                suffix: msg.suffix || "",
                textNear: () => textNearTap(line, msg.place),
              });
              found = results.length;
              setLookupResults(results);
            } else {
              await selectionLookup(
                text,
                dictDb!,
                (result) => {
                  found++;
                  setLookupResults((prev) => [...prev, result]);
                },
                { prefix: msg.prefix || "", suffix: msg.suffix || "", extendedDb },
              );
            }
            if (found === 0) {
              // "No results found" on its own says nothing about which of the
              // selection, the mode or the dictionary came up short.
              warnOnce(
                `empty-selection:${text}`,
                `selection lookup found nothing for ${JSON.stringify(text)} ` +
                  `(mode ${isNameMode ? "name" : isAutoMode ? "auto" : "word"}, ` +
                  `prefix ${JSON.stringify(msg.prefix || "")}, ` +
                  `suffix ${JSON.stringify(msg.suffix || "")})`,
              );
            }
          } else {
            const tapOffset = msg.tapOffset as number;
            // Name mode walks spans too, so it refuses the same starts a word
            // walk does: without this, 注文したから answers the surname たから
            // from inside 注文した.
            const nameModeStarts =
              isNameMode && dictDb && tapOffset > 0
                ? await okuriganaStartsForTap(text, tapOffset, dictDb)
                : undefined;
            const results = isNameMode
              ? tapOffset > 0
                ? await nameLookupWithOffset(text, tapOffset, extendedDb!, nameModeStarts)
                : await nameLookup(text, extendedDb!)
              : isAutoMode
                ? await autoLookupInText(text, tapOffset, dictDb!, extendedDb, () =>
                    textNearTap(text, msg.place),
                  )
                : await smartLookupWithOffset(text, tapOffset, dictDb!, extendedDb);

            setLookupResults(results);
            endLookup = () => setLookupLoading(false);
            appendBookmarkedWordsInSpan(
              placementId,
              tapOffset,
              results,
              (msg.run as string | null) ?? null,
              (msg.runOffset as number | null) ?? null,
            ).catch((err) => {
              console.error("[reader] could not offer the bookmarked words in a tap", err);
            });
            scheduleTapTooltipFallback({
              placementId,
              text: results.length > 0 ? results[0].matchedText : text,
              x: msg.x ?? 0,
              y: msg.y ?? 0,
            });

            // A long press that fired while this lookup was in flight has
            // bumped the counter and painted its own run. Refining the tap's
            // highlight now would wipe it and paint a different word under the
            // open sheet.
            if (results.length > 0 && placementId === highlightPlacementRequestRef.current) {
              const matchStart = results[0].matchStart ?? tapOffset;
              const startDelta = matchStart - tapOffset;
              readerViewRef.current?.postMessage(
                JSON.stringify({
                  type: "highlight",
                  placementId,
                  start: startDelta,
                  length: results[0].matchedText.length,
                }),
              );
            }
          }
          setLookupLoading(false);
        } else if (msg.type === "furiganaPin") {
          void openFuriganaPinSheet(
            typeof msg.run === "string" ? msg.run : "",
            typeof msg.currentReading === "string" ? msg.currentReading : "",
          );
        } else if (msg.type === "error") {
          setLookupResults([]);
          setLookupLoading(false);
          setLookupError(msg.message || "An error occurred");
          setShowLookupPopup(true);
        } else if (msg.type === "scroll") {
          if (msg.sliceId !== sliceRef.current?.id) return;
          if (msg.charOffset !== scrollPosRef.current) {
            setTimesPastEnd(0);
            // Not while a jump is on its way, which may fail.
            if (leftRef.current && reloadRef.current?.jumpTo == null) {
              const turns = leftRef.current.turns + 1;
              const isBack = msg.charOffset === leftRef.current.charOffset;
              setLeft(turns < TURNS_TO_READ_ON && !isBack ? { ...leftRef.current, turns } : null);
            }
          }
          scrollPosRef.current = msg.charOffset;
          const finished = isBookFinished({
            isLastPageOfWindow: !!msg.isLastPage,
            loadedEndChar: msg.loadedEndChar,
            totalChars: modelRef.current?.totalChars ?? 0,
          });
          // A finished book opened where more of it fits after its place has not been unread.
          const staysFinished =
            (lastPersistedReadCompleteRef.current &&
              msg.charOffset === lastPersistedCharOffsetRef.current) ||
            msg.charOffset === finishedAtRef.current;
          pendingReadCompleteRef.current = finished || staysFinished;
          const flushMode = getReaderProgressFlushMode({
            initialScrollHandled: initialScrollFiredRef.current,
            isLastPage: finished,
            lastPersistedReadComplete: lastPersistedReadCompleteRef.current,
          });
          if (flushMode === "skip") {
            initialScrollFiredRef.current = true;
          } else {
            scheduleReadingProgressFlush(flushMode === "immediate");
          }
        } else if (msg.type === "pageRendered") {
          const model = modelRef.current;
          const slice = sliceRef.current;
          if (!model || !slice || msg.sliceId !== slice.id) return;
          const epoch = furiganaEpochRef.current;
          const outdated = () => epoch !== furiganaEpochRef.current || slice !== sliceRef.current;
          slice.turnAwaited = msg.turnAwaited ?? null;
          const pageEnd = msg.lastCharOffset + 1;
          const isNear = msg.pagesAhead !== undefined && msg.pagesAhead < PAGES_AHEAD_OF_EDGE;
          const isNextDue =
            slice.endChar < model.totalChars && (isNear || pageEnd >= slice.endChar);
          if (isNextDue && !slice.nextPrefetching) {
            slice.nextPrefetching = true;
            const hasFuri =
              kanjiSetRef.current != null ||
              hasFuriganaActive(
                sourceFuriganaEnabledRef.current,
                readerNameFuriganaRef.current,
                readerCounterFuriganaRef.current,
                furiganaRuleLevelsRef.current,
                hasSourceFuriganaRef.current,
                furiganaPinsRef.current.size > 0,
              );
            const screen = Dimensions.get("window");
            const cpp = calcCharsPerPage(screen.width, screen.height, fontSizeRef.current, hasFuri);
            const nextSlice = sliceContent(model, slice.endChar, cpp * 3);
            const { charOffset: nextStart, endChar: newEnd } = nextSlice;
            const nextHtml = await renderSliceHtml({
              sliceText: nextSlice.text,
              startChar: nextStart,
              charCount: nextSlice.text.length,
              format: formatRef.current,
              hasFuri,
              sourceDefault: sourceFuriganaEnabledRef.current,
              ruleLevels: furiganaRuleLevelsRef.current,
              includeCounters: readerCounterFuriganaRef.current,
              includeNames: readerNameFuriganaRef.current,
            })
              .catch((error) => {
                if (!outdated()) tellPartFailed(slice, "next", error);
                throw error;
              })
              .finally(() => (slice.nextPrefetching = false));
            if (outdated()) return;
            isPartFailureToldRef.current = false;
            slice.endChar = newEnd;
            // The WebView deletes everything after this character before it
            // appends, so the matcher's copy is cut at the same place. Left
            // whole it would describe a paragraph the page no longer shows,
            // and a bookmark placement is keyed by the text of its run.
            const before = slice.pieces.filter(({ startChar }) => startChar < nextStart);
            const last = before.pop();
            if (last) {
              const html = truncateHtmlAtVisibleChars(last.html, nextStart - last.startChar);
              before.push({ ...last, html });
            }
            slice.pieces = [...before, { startChar: nextStart, html: nextHtml }];
            readerViewRef.current?.postMessage(
              JSON.stringify({
                type: "setNextContent",
                html: nextHtml,
                replaceFromChar: nextStart,
                loadedEndChar: newEnd,
              }),
            );
            void syncBookmarkHighlights();
          }

          const localPage = msg.localPage ?? 1;
          if (localPage <= PAGES_AHEAD_OF_EDGE && slice.startChar > 0 && !slice.backPrefetching) {
            slice.backPrefetching = true;
            const hasFuri =
              kanjiSetRef.current != null ||
              hasFuriganaActive(
                sourceFuriganaEnabledRef.current,
                readerNameFuriganaRef.current,
                readerCounterFuriganaRef.current,
                furiganaRuleLevelsRef.current,
                hasSourceFuriganaRef.current,
                furiganaPinsRef.current.size > 0,
              );
            const screen = Dimensions.get("window");
            const cpp = calcCharsPerPage(screen.width, screen.height, fontSizeRef.current, hasFuri);
            const from = Math.max(0, slice.startChar - cpp * 10);
            const end = slice.startChar;
            const { text, charOffset: startChar } = sliceContent(model, from, end - from);
            const html = await renderSliceHtml({
              sliceText: text,
              startChar,
              charCount: text.length,
              format: formatRef.current,
              hasFuri,
              sourceDefault: sourceFuriganaEnabledRef.current,
              ruleLevels: furiganaRuleLevelsRef.current,
              includeCounters: readerCounterFuriganaRef.current,
              includeNames: readerNameFuriganaRef.current,
            }).catch((error) => {
              slice.backPrefetching = false;
              if (!outdated()) tellPartFailed(slice, "previous", error);
              throw error;
            });
            // The page may have let go meanwhile of what this goes before.
            if (outdated() || slice.startChar !== end || startChar >= end) {
              slice.backPrefetching = false;
              return;
            }
            isPartFailureToldRef.current = false;
            slice.pieces.unshift({ startChar, html });
            slice.startChar = startChar;
            readerViewRef.current?.postMessage(
              JSON.stringify({
                type: "setPrevContent",
                html,
                charCount: end - startChar,
                endChar: end,
              }),
            );
            void syncBookmarkHighlights();
          }
        } else if (msg.type === "backPrefetchDone") {
          const slice = sliceRef.current;
          if (slice && msg.sliceId === slice.id) slice.backPrefetching = false;
        } else if (msg.type === "frontLetGo") {
          const slice = sliceRef.current;
          if (!slice || msg.sliceId !== slice.id) return;
          slice.pieces = slice.pieces.filter(({ startChar }) => startChar >= msg.startChar);
          slice.startChar = msg.startChar;
        } else if (msg.type === "pastEnd") {
          if (msg.sliceId !== sliceRef.current?.id || reloadRef.current?.jumpTo != null) return;
          setTimesPastEnd(++lastTimePastEndRef.current);
          // A book that was opened at its end has turned no page to it.
          pendingReadCompleteRef.current = true;
          scheduleReadingProgressFlush(true);
        } else if (msg.type === "pageText") {
          const isWanted = () => msg.request === pageWordsRequestRef.current;
          if (!isWanted()) return;
          clearTimeout(pageTextTimerRef.current);
          try {
            if (msg.failure) throw new Error(msg.failure);
            if (!dictDb) throw new Error("there is no dictionary");
            const words = await wordsOnPage(msg, dictDb, extendedDb);
            if (isWanted()) setPageWords({ status: "ready", words });
          } catch (err) {
            console.warn("[reader] could not list the words of a page", err);
            if (isWanted()) setPageWords({ status: "failed" });
          }
        } else if (msg.type === "percentTap") {
          setShowJumpSlider(true);
        } else if (msg.type === "ready") {
          documentReadyRef.current = true;
          // A document boots from the HTML baked at open time. If the page has
          // moved or been repainted since, re-seed it, or the reader jumps back.
          // Until that lands it reports where it was opened, which is ignored.
          if (msg.sliceId !== sliceRef.current?.id) {
            sliceRef.current = null;
            await reloadAtChar();
            return;
          }
          void syncBookmarkHighlights();
        }
      } catch (err) {
        console.warn("[reader] could not handle a message of the page", err);
        endLookup();
      }
    },
    [
      appendBookmarkedWordsInSpan,
      clearPendingTapTooltip,
      clearPendingTapTooltipTimer,
      dictDb,
      extendedDb,
      openFuriganaPinSheet,
      postReload,
      reloadAtChar,
      setLeft,
      renderSliceHtml,
      scheduleReadingProgressFlush,
      scheduleTapTooltipFallback,
      settleForBootSlice,
      syncBookmarkHighlights,
      tellPartFailed,
      textNearTap,
    ],
  );

  // The webview document was destroyed and remounted; the next "ready" belongs
  // to a fresh document that still carries the open-time position.
  const handleDocumentTerminated = useCallback(() => {
    documentReadyRef.current = false;
    sliceRef.current = null;
    // It will not answer any more.
    setPageWords((list) => (list?.status === "loading" ? { status: "failed" } : list));
  }, []);

  const handleCopy = useCallback(() => {
    if (!copyTooltip) return;
    readerViewRef.current?.postMessage(
      JSON.stringify({ type: "copyToClipboard", text: copyTooltip.text }),
    );
    setCopied(true);
    setTimeout(() => {
      setCopyTooltip(null);
      setCopied(false);
    }, 800);
  }, [copyTooltip]);

  const applyFontSizeChange = useCallback(
    (newSize: number) => {
      const rounded = Math.round(newSize);
      fontSizeRef.current = rounded;
      setFontSize(rounded);
      const hasFuri =
        kanjiSetRef.current != null ||
        hasFuriganaActive(
          sourceFuriganaEnabledRef.current,
          readerNameFuriganaRef.current,
          readerCounterFuriganaRef.current,
          furiganaRuleLevelsRef.current,
          hasSourceFuriganaRef.current,
          furiganaPinsRef.current.size > 0,
        );
      const lineHeight = hasFuri ? `${rounded * 2}px` : `${Math.round(rounded * 1.5)}px`;
      readerViewRef.current?.postMessage(
        JSON.stringify({ type: "setFontSize", size: rounded, lineHeight }),
      );
      setBook((prev) => (prev ? { ...prev, fontSize: rounded } : prev));
      void bookSource?.savePreferences?.({ bookId, fontSize: rounded });
    },
    [bookId, bookSource],
  );

  const createSettingsDraft = useCallback(
    (): JapaneseReaderSettingsDraft => ({
      fontSize: fontSizeRef.current,
      pageAnimations,
      sourceFuriganaEnabled,
      readerCounterFurigana,
      readerNameFurigana,
      readerBookmarkHighlights,
      furiganaRuleLevels: cloneRuleLevels(furiganaRuleLevels),
    }),
    [
      furiganaRuleLevels,
      pageAnimations,
      readerBookmarkHighlights,
      readerCounterFurigana,
      readerNameFurigana,
      sourceFuriganaEnabled,
    ],
  );

  const applySettingsDraft = useCallback(
    (draft: JapaneseReaderSettingsDraft) => {
      const current = createSettingsDraft();
      const diff = getReaderSettingsDiff(current, draft);
      if (!diff.anyChanged) return;

      if (diff.fontSizeChanged) {
        applyFontSizeChange(draft.fontSize);
      }

      startTransition(() => {
        if (diff.pageAnimationsChanged) {
          settingsActions.setPageAnimations(draft.pageAnimations);
        }
        if (diff.bookmarkHighlightsChanged) {
          settingsActions.setReaderBookmarkHighlights(draft.readerBookmarkHighlights);
        }
        if (diff.furiganaChanged) {
          settingsActions.setSourceFuriganaEnabled(draft.sourceFuriganaEnabled);
          settingsActions.setReaderCounterFurigana(draft.readerCounterFurigana);
          settingsActions.setReaderNameFurigana(draft.readerNameFurigana);
          settingsActions.setFuriganaRuleLevels(cloneRuleLevels(draft.furiganaRuleLevels));
        }
      });
    },
    [applyFontSizeChange, createSettingsDraft, settingsActions],
  );

  const jumpPercent = useMemo(() => {
    const totalChars = totalCharsRef.current;
    if (totalChars <= 0) return 0;
    const percent = Math.round((scrollPosRef.current / totalChars) * 100);
    return pendingReadCompleteRef.current ? percent : Math.min(99, percent);
  }, [showJumpSlider, loadingState.runId]);

  const jumpTo = useCallback(
    async (charOffset: number) => {
      setTimesPastEnd(0);
      // Where it was going may have been saved already, and it may fail.
      await reloadAtChar({ jumpTo: charOffset }).finally(() => scheduleReadingProgressFlush());
    },
    [reloadAtChar, scheduleReadingProgressFlush],
  );

  const jumpToPercent = useCallback(
    async (percent: number) => {
      setShowJumpSlider(false);
      const totalChars = totalCharsRef.current;
      if (totalChars <= 0) return;
      // Of two jumps in a row, the first one left the place where the book was read.
      const before = leftRef.current;
      const from = before?.charOffset ?? scrollPosRef.current;
      const charOffset = Math.round((percent / 100) * totalChars);
      if (!before) finishedAtRef.current = pendingReadCompleteRef.current ? from : null;
      const left = charOffset === from ? null : { charOffset: from, turns: 0 };
      setLeft(left);
      try {
        await jumpTo(charOffset);
      } catch (error) {
        // An earlier jump may not have landed either, as this one took its place.
        const isThere = before?.charOffset === scrollPosRef.current;
        if (leftRef.current === left) setLeft(isThere ? null : before);
        throw error;
      }
    },
    [jumpTo, setLeft],
  );

  const goWayBack = useCallback(async () => {
    const left = leftRef.current;
    if (!left) return;
    await jumpTo(left.charOffset).finally(() => {
      // Another jump can have overtaken it, and then failed. Or it failed itself, and so did the
      // one that it is to undo.
      if (leftRef.current === left && scrollPosRef.current === left.charOffset) setLeft(null);
    });
  }, [jumpTo, setLeft]);

  const wayBack = left && ((left.charOffset / totalCharsRef.current) * 100).toFixed(1);

  return {
    book,
    missingBook,
    html,
    fontSize,
    hasSourceFurigana,
    lookupMode,
    setLookupMode,
    cycleLookupMode,
    readerViewRef,
    readerViewProps: html
      ? { html, onMessage: handleMessage, onContentProcessTerminated: handleDocumentTerminated }
      : null,
    loadingState,
    lookupResults,
    lookupLoading,
    lookupError,
    lookupQuery,
    showLookupPopup,
    closeLookupPopup,
    copyTooltip,
    copied,
    handleCopy,
    clearCopyTooltip: () => {
      setCopyTooltip(null);
      setCopied(false);
    },
    showJumpSlider,
    dismissJumpSlider: () => setShowJumpSlider(false),
    jumpPercent,
    jumpToPercent,
    wayBack,
    goWayBack,
    timesPastEnd,
    createSettingsDraft,
    applySettingsDraft,
    patchBook: (patch) => setBook((prev) => (prev ? { ...prev, ...patch } : prev)),
    furiganaPins: furiganaPinsRef.current,
    setFuriganaPin,
    clearFuriganaPin,
    clearAllFuriganaPins,
    furiganaPinTarget,
    closeFuriganaPinSheet,
    pageWords,
    openPageWords,
    closePageWords,
    tapPageWord,
  };
}
