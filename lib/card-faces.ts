import { toHiragana, toKatakana } from "wanakana";
import type { CardFace, DictEntry, KanjiCharacter, PitchAccent } from "@/db/types";
import { withoutDots } from "@/lib/japanese-surface";
import { isCrudeSense, markOfSense } from "@/lib/sense-tags";
import { getTargetReading } from "@/lib/typing-utils";
import { spellingOf, type SpelledEntry } from "@/lib/word-spelling";

/**
 * What a flashcard shows, and in what order. Lives here rather than inside the
 * study screen so a face can be reasoned about — and tested — without mounting
 * three thousand lines of it.
 */

/** Every face, in the order a card stacks them. */
export const CARD_FACES: readonly CardFace[] = ["kanji", "keyword", "kana", "english", "mnemonic"];

export function isCardFace(value: unknown): value is CardFace {
  return typeof value === "string" && (CARD_FACES as readonly string[]).includes(value);
}

/**
 * Faces as stored — a JSON string or an array — reduced to the ones this build
 * knows. A list configured on a newer build can name a face this one has never
 * heard of; dropping it shows fewer faces, where keeping it showed a blank one,
 * because every lookup past this point assumes the face exists.
 */
export function parseFaces(raw: unknown, fallback: CardFace[]): CardFace[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [...fallback];
    }
  }
  if (!Array.isArray(value)) return [...fallback];
  const faces = value.filter(isCardFace);
  return faces.length > 0 ? faces : [...fallback];
}

/** Unknown faces sort last rather than comparing NaN and scrambling the rest. */
const FACE_RANK: Record<CardFace, number> = {
  kanji: 0,
  keyword: 1,
  kana: 2,
  english: 3,
  mnemonic: 4,
};

export function faceRank(face: string): number {
  return (FACE_RANK as Record<string, number | undefined>)[face] ?? CARD_FACES.length;
}

export function sortFaces(faces: CardFace[]): CardFace[] {
  return [...faces].sort((a, b) => faceRank(a) - faceRank(b));
}

/**
 * The faces a card can actually show, never empty. Every face but `kanji` can
 * come up blank — 9,849 of the 12,849 kanji have no Heisig keyword, and most
 * have no story — and a card whose only face has nothing to render is a card
 * the learner cannot answer, with no way to tell it from a bug.
 */
export function shownFaces(
  faces: CardFace[],
  canRender: (face: CardFace) => boolean,
  /** Tried in order when nothing the learner chose can render. */
  fallbacks: CardFace[] = ["kanji"],
): CardFace[] {
  const shown = faces.filter(canRender);
  if (shown.length > 0) return shown;
  // `kanji` last and unconditionally: it is the only face that always renders,
  // and a card has to show something.
  return [fallbacks.find(canRender) ?? "kanji"];
}

/** What a card shows: its front, and turned over the front again above the line and the answer below it. */
export interface CardSides {
  front: CardFace[];
  above: CardFace[];
  below: CardFace[];
}

/**
 * The sides of the card of a word. In a word in kana the faces "kanji" and "kana" are the same text: it stands on each
 * side once, turned over with its pitch, and what the front has said already is no answer.
 */
export function sidesOfWord(entry: SpelledEntry, front: CardFace[], back: CardFace[]): CardSides {
  if (!spellingOf(entry).isKana) return { front, above: front, below: back };
  const once = (faces: CardFace[]) => [
    ...new Set(faces.map((face): CardFace => (face === "kanji" ? "kana" : face))),
  ];
  const above = once(front);
  const below = once(back).filter((face) => !above.includes(face));
  return {
    front: front.includes("kana") ? front.filter((face) => face !== "kanji") : front,
    above,
    // With nothing new to say the meaning is the answer, unless the front has asked with it.
    below: below.length > 0 ? below : above.includes("english") ? once(back) : ["english"],
  };
}

/**
 * The sides of a card whose reading is typed. A face that shows the reading is no question: the others ask, or else the
 * meaning. Asked without its kanji a card has the reading in its answer. A word without a meaning keeps its front.
 */
export function typedSidesOfWord(entry: DictEntry, front: CardFace[], back: CardFace[]): CardSides {
  const isAnswer = (face: CardFace) =>
    face === "kana" || (face === "kanji" && spellingOf(entry).isKana);
  const others = front.filter((face) => !isAnswer(face));
  if (others.includes("kanji") && others.length === front.length)
    return sidesOfWord(entry, front, back);
  if (others.length === 0 && getFaceText(entry, "english") === "")
    return sidesOfWord(entry, front, back);
  const asked: CardFace[] = others.length > 0 ? others : ["english"];
  const answer = sortFaces([...new Set<CardFace>([...front, ...back, "kana"])]);
  return sidesOfWord(
    entry,
    asked,
    answer.filter((face) => !asked.includes(face)),
  );
}

/** The faces to show: the keyword is the course's, and without it the meaning stands there. */
export function withoutKeyword(faces: CardFace[]): CardFace[] {
  return [...new Set(faces.map((face) => (face === "keyword" ? "english" : face)))];
}

/** The learner's own keyword if they set one, else Heisig's. */
export function resolveKeywordFace(
  userKeyword: string | null | undefined,
  heisigKeyword: string | null | undefined,
): string {
  return userKeyword?.trim() || heisigKeyword?.trim() || "";
}

/** How a reading sounds, however it is written: エッセイ is エッセー, シー・エム is シーエム and ぼーっと is ぼうっと. */
const soundOf = (reading: string) =>
  toHiragana(toKatakana(withoutDots(reading)))
    .replace(/([えけせてねへめれげぜでべぺぇ])い/g, "$1え")
    .replace(/([おこそとのほもよろごぞどぼぽょぉ])う/g, "$1お");

/** The accent of the reading a card shows, in its letters. Never that of another reading: グアム has only ガム's. */
export function accentOf(entry: DictEntry): PitchAccent | null {
  const reading = getTargetReading(entry);
  const accent =
    entry.pitchAccents.find((one) => one.reading === reading) ??
    entry.pitchAccents.find((one) => soundOf(one.reading) === soundOf(reading));
  // The accent is counted in the sounds, and a dot is none.
  return accent ? { ...accent, reading: withoutDots(reading) } : null;
}

/** The senses a card asks for: 犬 is not learned as "loser; asshole". The page of the word has them all. */
const sensesToLearn = ({ senses }: DictEntry) => {
  const firstPlain = senses.findIndex(({ misc }) => !markOfSense(misc));
  return senses.filter(({ misc }, i) => firstPlain === -1 || i < firstPlain || !isCrudeSense(misc));
};

export function getFaceText(entry: DictEntry, face: CardFace): string {
  switch (face) {
    case "kanji":
      return spellingOf(entry).text;
    case "kana":
      return getTargetReading(entry);
    case "english": {
      const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"];
      const senses = sensesToLearn(entry);
      const parts = senses.map((sense, i) => {
        const glosses = sense.glosses.filter((g) => g.lang === "eng").map((g) => g.text);
        if (glosses.length === 0) return null;
        // The mark first, as the end of a long meaning is cut off.
        const text = `${markOfSense(sense.misc)} ${glosses.join(", ")}`.trim();
        return senses.length > 1 ? `${CIRCLED[i] ?? `(${i + 1})`} ${text}` : text;
      });
      return parts.filter(Boolean).join(" ");
    }
    // A word has no RTK frame and no story of its own: both are rendered by the
    // screen from the kanji's notes, and neither applies here.
    case "keyword":
    case "mnemonic":
      return "";
  }
}

export function getKanjiFaceText(kanji: KanjiCharacter, face: CardFace): string {
  switch (face) {
    case "kanji":
      return kanji.literal;
    case "kana":
      return [...kanji.readingsOn, ...kanji.readingsKun].join("、");
    case "english":
      return kanji.meanings.join(", ");
    // Both are rendered by the screen, from the course and the kanji's notes.
    case "keyword":
    case "mnemonic":
      return "";
  }
}

/** Of the text on the back of a flashcard. */
export const BACK_FONT_SIZES: Record<CardFace, number> = {
  kanji: 28,
  kana: 22,
  english: 18,
  mnemonic: 28,
  keyword: 22,
};
export const backLineHeight = (face: CardFace) => Math.round(BACK_FONT_SIZES[face] * 1.3);

const BORDERS = 2;
/** Between two faces on the same side of the line. */
const FACE_GAP = 4;
/** The line between question and answer, `h-px` with `mt-6` and `mb-4`. */
const lineBetween = (rem: number) => 1 + 2.5 * rem;

interface MeaningRoom {
  question: CardFace[];
  answer: CardFace[];
  /** Of the card. */
  height: number;
  fontScale: number;
  /** Of NativeWind, which is less on phones. */
  rem: number;
}

/**
 * The most lines that a meaning can have on the back as the question, so that the answer below is
 * in view: all that can be seen, into the padding. As the answer it is whole, and the back scrolls.
 */
export function linesOfMeaning({ question, answer, height, fontScale, rem }: MeaningRoom) {
  const faces = [...question, ...answer];
  // Nobody knows how long a story is.
  if (faces.includes("mnemonic")) return undefined;
  const gaps = Math.max(0, question.length - 1) + Math.max(0, answer.length - 1);
  let room = height - BORDERS - lineBetween(rem) - gaps * FACE_GAP;
  for (const face of faces)
    if (face !== "english") room -= (face === "keyword" ? 2 : 1) * backLineHeight(face) * fontScale;
  return Math.max(1, Math.floor(room / (backLineHeight("english") * fontScale)));
}

/** Below this a word takes another line instead of getting smaller, up to three. */
const LEAST_WORD_SIZE = 36;
/** All readings of a kanji can be 86 characters. They take as many lines as this size needs. */
const LEAST_LONG_SIZE = 20;
const MOST_LINES = 9;

/**
 * The size and the lines of a Japanese word that is no wider than `width`, as its characters are as wide
 * as they are high. A browser does not shrink a text to fit, as the phones do.
 */
export function fitWord(text: string, size: number, width: number) {
  const count = [...text].length;
  for (let lines = 1; ; lines++) {
    const fitting = Math.min(size, Math.floor(width / Math.ceil(count / lines)));
    const least = Math.min(size, lines < 3 ? LEAST_WORD_SIZE : LEAST_LONG_SIZE);
    if (fitting >= least || lines === MOST_LINES) return { size: fitting, lines };
  }
}
