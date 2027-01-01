export interface DictEntry {
  id: number;
  common: boolean;
  jlptLevel: number | null;
  kanji: DictKanji[];
  kana: DictKana[];
  senses: DictSense[];
  pitchAccents: PitchAccent[];
}

export interface DictKanji {
  text: string;
  common: boolean;
  tags: string[];
}

export interface DictKana {
  text: string;
  romaji: string | null;
  common: boolean;
  tags: string[];
}

export interface DictSense {
  partOfSpeech: string[];
  glosses: Gloss[];
  field: string | null;
  misc: string | null;
  info: string | null;
}

export interface Gloss {
  lang: string;
  text: string;
}

export interface PitchAccent {
  reading: string;
  pitchNumber: number;
}

export interface EnglishMatchEntry {
  entry: DictEntry;
  matchedGloss: string;
}

export interface GlossGroup {
  gloss: string;
  entries: DictEntry[];
}

export interface NameEntry {
  id: number;
  kanji: string | null;
  kana: string;
  nameType: string | null;
  translation: string | null;
}

export interface SearchResults {
  japanese: DictEntry[];
  english: DictEntry[];
  englishMatches?: EnglishMatchEntry[];
  /** Where no entry is for the whole text: the word it begins with, whose entries come first. */
  firstWord?: string;
  /** What `firstWord` is if the dictionary has only a name for it. */
  firstName?: NameEntry;
}

export interface CounterReading {
  number: string;
  numberKanji: string;
  combinedKanji: string;
  reading: string;
}

export interface CounterEntry {
  counterId: number;
  counterKanji: string;
  counterReading: string;
  counterGloss: string | null;
  readings: CounterReading[];
}

// ─── Kanji types ───

export interface KanjiCharacter {
  literal: string;
  grade: number | null;
  strokeCount: number;
  frequencyRank: number | null;
  jlptOld: number | null;
  jlptLevel: number | null;
  readingsOn: string[];
  readingsKun: string[];
  meanings: string[];
  nanori: string[];
  radicalClassical: number | null;
  radicalNelson: number | null;
  unicodeCodepoint: string;
  strokePaths: StrokePath[];
  /** Wiktionary's account of where the glyph came from; null before dict v25. */
  glyphOrigin: string | null;
}

export interface StrokePath {
  type: string;
  d: string;
}

export interface SimilarKanji {
  literal: string;
  score: number;
  rank: number;
}

// RTK primitive-element decomposition (in the course file).
export interface KanjiPrimitive {
  position: number;
  glyph: string | null; // real Unicode glyph, or null for invented primitives
  primitiveId: number | null; // link target for invented primitives
  keyword: string | null;
  isPrimitive: boolean;
  displayGlyph: string | null; // RTK-font substitute char for invented primitives, else null
}

export interface Primitive {
  id: number;
  keyword: string | null;
  displayGlyph: string | null;
  realGlyph: string | null;
  strokes: number | null;
}

// SRS card display modes
// "keyword" is the RTK frame's keyword — the learner's own override from
// user_kanji_notes, else Heisig's. "english" is the dictionary's meanings,
// which is a different question.
export type CardFace = "kanji" | "kana" | "english" | "mnemonic" | "keyword";

export type FlashcardMode = "add_order" | "simple_srs" | "srs";

export interface WordList {
  id: string;
  name: string;
  description: string | null;
  flashcardMode: FlashcardMode;
  frontFaces: CardFace[];
  backFaces: CardFace[];
  configured: boolean;
  studyPosition: number;
  autoPlayAudio: boolean;
  confusionDetection: boolean;
  voiceMode: boolean;
  typingMode: boolean;
  mnemonicCloze: boolean;
  disableFlipAnimation: boolean;
  disableSwipeAnimation: boolean;
  learningSteps: string[] | null;
  relearningSteps: string[] | null;
  /** New cards a simple-SRS session, or a study day in FSRS, may begin. Absent reads as the default. */
  newPerSession?: number | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
  /** Its words and kanji. */
  entryCount?: number;
  /** How many of these are kanji. */
  kanjiCount?: number;
  studyProgress?: { learned: number; learning: number; unlearned: number };
}

/** As the library lists it, without its text. */
export interface Book {
  id: string;
  title: string;
  author: string;
  aozoraId: number | null;
  sourceId: string | null;
  source: "aozora" | "import" | "syosetu" | "article";
  charOffset: number;
  totalChars: number;
  fontSize: number;
  createdAt: string;
  updatedAt: string;
  lastReadAt: string | null;
  sourceUrl: string | null;
  imageUrl: string | null;
  saved: number;
  readComplete: number;
}

// Discriminated union for items in a list
export type ListItem =
  | { kind: "entry"; entry: DictEntry }
  | { kind: "kanji"; kanji: KanjiCharacter };

// Helper for unique keys in Sets/Maps
export function listItemKey(item: ListItem): string {
  return item.kind === "entry" ? `e:${item.entry.id}` : `k:${item.kanji.literal}`;
}

export interface SrsCardRow {
  id: string;
  entryId: number;
  kanjiLiteral: string | null;
  listId: string | null;
  due: string;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  reps: number;
  lapses: number;
  state: number;
  lastReview: string | null;
  frontMode: CardFace;
  backMode: CardFace;
  createdAt: string;
  updatedAt: string;
  // Simple SRS fields (nullable, only used in simple_srs mode)
  simpleStage: number | null;
  simpleN: number | null;
  simpleInterval: number | null;
  /** 1 while the card is recovering from a lapse — see stores/simple-srs.ts. */
  simpleRelearning: number | null;
  /** Correct answers in a row so far, toward the three a learning card needs. */
  simpleRun: number | null;
  // Confusion detection cooldown
  lastConfusionCheck: string | null;
  // FSRS learning step index
  learningSteps: number;
}
