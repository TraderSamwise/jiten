export type { JapaneseReaderBackend, ReaderBookSource, ReaderSqlDb } from "./backend";
export {
  applyBookmarkHighlightsToHtml,
  applyResolvedBookmarkHighlightsToHtml,
  entryAdmitsInflection,
  explainBookmarkedWordSurfacesInHtml,
  matchBookmarksInHtml,
  resolveBookmarkedWordSurfacesInHtml,
} from "./bookmarks";
export type { BookmarkMatch, BookmarkRunPlacements, BookmarkSurfaceProvenance } from "./bookmarks";
export { deinflect, posTagsToTypeMask } from "./deinflect";
export type { DeinflectCandidate } from "./deinflect";
export { hasNameFreqColumn } from "./ext-columns";
export { lookupExactJapaneseMany } from "./lookup-db";
export {
  applyFuriganaToHtml,
  buildFuriganaKanjiSet,
  extractSurfacesFromHtml,
  injectRubySpacers,
  resolveFuriganaBatch,
  serializeKanjiSet,
} from "./furigana";
export {
  defaultFuriganaMatchLevels,
  defaultReaderFuriganaRuleLevels,
  defaultReaderFuriganaSettings,
} from "./furigana-types";
export { furiganaReadingCandidates } from "./furigana-pins";
export type { FuriganaCandidateSource, FuriganaReadingCandidate } from "./furigana-pins";
export { getSelectionToolbarPosition } from "@tradersamwise/jiten-reader-core";
export {
  autoLookupWithOffset,
  autoSelectionLookup,
  chooseAutoLookupResults,
  decomposeWord,
  nameLookup,
  nameLookupWithOffset,
  selectionLookup,
  smartLookupWithOffset,
} from "./lookup";
export { numberInKanji } from "./numerals";
export { useJapaneseReader } from "./use-japanese-reader";
export type {
  ReaderBookRecord,
  ReaderBookmarkMembership,
  ReaderDictEntry,
  ReaderDictKana,
  ReaderDictKanji,
  ReaderDictSense,
  ReaderFuriganaPins,
  ReaderGloss,
  LookupKind,
  LookupResult,
  ReaderLookupKind,
  ReaderLookupMode,
  ReaderLookupResult,
  ReaderNameEntry,
  ReaderPitchAccent,
  ReaderViewProps,
  ReaderViewRef,
} from "./types";
export type { ReaderPageWord } from "./page-words";
export type {
  FuriganaEntry,
  FuriganaKanjiSet,
  FuriganaMatchLevel,
  ReaderFuriganaRule,
  ReaderFuriganaSettings,
} from "./furigana-types";
export type {
  JapaneseReaderSettings,
  JapaneseReaderSettingsActions,
  JapaneseReaderSettingsDraft,
  ReaderLoadingState,
  ReaderPageWords,
  ReaderSelectionTooltip,
  UseJapaneseReaderOptions,
  UseJapaneseReaderResult,
} from "./use-japanese-reader";
