import Encoding from "encoding-japanese";
import { SCHOOL_KANJI } from "./school-kanji";

const ROW = 188;

/**
 * The bytes with each of Windows' own characters, such as 髙 and 﨑, under the
 * code that encoding-japanese knows. Windows has two codes for most of them and
 * writes the one it does not know, which would come out as a question mark.
 */
function withKnownCodes(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const LOW = [0x81ca, 0xeefa, 0xeefb, 0xeefc, 0x878a, 0x8782, 0x8784, 0x81e6];
  const MATHS: Record<number, number> = {
    0x8790: 0x81e0,
    0x8791: 0x81df,
    0x8792: 0x81e7,
    0x8795: 0x81e3,
    0x8796: 0x81db,
    0x8797: 0x81da,
    0x879a: 0x81e6,
    0x879b: 0x81bf,
    0x879c: 0x81be,
    0xeef9: 0x81ca,
  };
  for (let i = 0; i + 1 < out.length; i++) {
    const lead = out[i];
    if (lead < 0x81 || (lead > 0x9f && lead < 0xe0) || lead > 0xfc) continue;
    const trail = out[i + 1];
    let code: number | undefined = MATHS[(lead << 8) | trail];
    if (lead >= 0xfa) {
      const at = (lead - 0xfa) * ROW + trail - (trail > 0x7f ? 0x41 : 0x40);
      if (at < 10) code = 0xeeef + at;
      else if (at < 20) code = 0x8754 + at - 10;
      else if (at < 28) code = LOW[at - 20];
      else {
        const cell = (at - 28) % ROW;
        code = ((0xed + Math.floor((at - 28) / ROW)) << 8) | (cell + (cell > 0x3e ? 0x41 : 0x40));
      }
    }
    if (code) {
      out[i] = code >> 8;
      out[i + 1] = code & 0xff;
    }
    i++;
  }
  return out;
}

/** `encoding-japanese` rather than TextDecoder, which knows only UTF-8 on Hermes. */
function convert(bytes: Uint8Array, from: "SJIS" | "EUCJP" | "JIS" | "UTF16LE" | "UTF16BE") {
  return Encoding.codeToString(Encoding.convert(bytes, { to: "UNICODE", from }));
}

const CONTROLS = /[\0-\x08\x0e-\x1a\x1c-\x1f]/;
/** All that is no character of a text in Japanese or a European language. */
const STRANGE =
  /[^\t\n\r\x20-\x7e\xa0-\u04ff\u2000-\u33ff\u3400-\u9fff\ud800-\udfff\uf900-\ufaff\ufe00-\ufe0f\uff00-\uffef]/;

/**
 * UTF-16 without a mark at its start, told by its first characters. Only for a file that has
 * control characters in any other encoding, where UTF-16 has its line ends, spaces, 、 and 。:
 * in Shift_JIS the digit of 100円 and half of its kanji would make a kana.
 */
function findUtf16(bytes: Uint8Array): "UTF16LE" | "UTF16BE" | undefined {
  const start = bytes.subarray(0, Math.min(2000, bytes.length - (bytes.length % 2)));
  return (["UTF16LE", "UTF16BE"] as const).find((encoding) => {
    const text = convert(start, encoding);
    // With its bytes the other way round a text has neither.
    const kana = text.match(/[\u3041-\u30fa]/g)?.length ?? 0;
    return !STRANGE.test(text) && (kana > text.length / 10 || /[\n\r ]/.test(text));
  });
}

/** The text, and whether that is a guess: nothing in Shift_JIS or EUC-JP says that it is that. */
function decode(bytes: Uint8Array): [text: string, isGuess: boolean] {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return [convert(bytes.subarray(2), "UTF16LE"), false];
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return [convert(bytes.subarray(2), "UTF16BE"), false];

  const utf8 = new TextDecoder("utf-8").decode(bytes);
  // Some old devices fill a file up at its end.
  let end = utf8.length;
  while (end > 0 && "\0\x1a\r\n".includes(utf8[end - 1])) end--;
  if (CONTROLS.test(utf8.slice(0, end))) {
    const utf16 = findUtf16(bytes);
    if (utf16) return [convert(bytes.subarray(0, bytes.length - (bytes.length % 2)), utf16), false];
  }
  if (/\x1b\$[@B]/.test(utf8)) return [convert(bytes, "JIS"), false];
  const count = (chars: RegExp) => utf8.match(chars)?.length ?? 0;
  const bad = count(/\ufffd/g);
  // The character itself can be in good UTF-8, where text was damaged before.
  if (bad === 0 || isUtf8(bytes)) return [utf8, false];
  // Otherwise a few bad bytes among good characters are damage. Shift_JIS and EUC-JP
  // are good UTF-8 in places, but as letters of other languages, and up to 7 for each bad.
  const good = count(/[^\0-\x7f\ufffd]/g);
  const japanese = count(/[\u2010-\u203b\u3000-\u9fff\uff00-\uffef]/g);
  if (japanese > bad || good > bad * 8) return [utf8, false];

  if (Encoding.detect(bytes, "EUCJP")) {
    // A word or two of Shift_JIS can be good EUC-JP: 車 is a half-width letter there,
    // and a word in half-width letters is rare kanji.
    const eucJp = convert(bytes, "EUCJP");
    const canBeHalfWidth = bytes.every((byte) => byte < 0x80 || (byte > 0xa0 && byte < 0xe0));
    if ((canBeHalfWidth ? /[\u3041-\u30fa]/ : /[\u3041-\u30fa\u4e00-\u9fff]/).test(eucJp)) {
      return [eucJp, true];
    }
  }
  return [convert(withKnownCodes(bytes), "SJIS"), true];
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const USUAL = new Set(SCHOOL_KANJI);
/** Signs that a text in any language can have, and the punctuation of Japanese. */
const SIGN = /[\0-\xbf\xd7\xf7\u2000-\u27bf\u3000-\u303f]/;
const KANA = /[\u3041-\u3096\u30a1-\u30fe\uff01-\uff5e]/;

const isStrange = (character: string) =>
  !SIGN.test(character) && !KANA.test(character) && !USUAL.has(character);

/**
 * Whether the letters are unusual for Japanese, as of a text in another language that was read as
 * Shift_JIS. Of 129 books each has over 80% kana and kanji of primary school, and of samples in
 * ten other languages none has over 40%. `unreadable` as `decodeFile()` gives it: an accented
 * letter before a space is no character at all.
 */
export function isUnusual(text: string, unreadable: number): boolean {
  const characters = [...text.slice(0, 20_000)];
  const letters = characters.filter((character) => !SIGN.test(character));
  const strange = letters.filter(isStrange).length + unreadable * characters.length;
  return strange > letters.length - letters.filter(isStrange).length;
}

/** Some of the text on one line, around the first letter that is unusual, for somebody to look at. */
export function unusualPart(text: string, unreadable: number): string {
  const characters = [
    ...text
      .slice(0, 20_000)
      .replace(/[\s\0-\x1f]+/g, " ")
      .trim(),
  ];
  // One of the text's own has a space or a quote behind it, and a letter that cannot be read a letter.
  const isUnread = (character: string, at: number) =>
    unreadable > 0 && character === "?" && /[a-z]/i.test(characters[at + 1] ?? "");
  let first = characters.findIndex((each, at) => isStrange(each) || isUnread(each, at));
  if (first < 0 && unreadable > 0) first = characters.lastIndexOf("?");
  const from = Math.max(0, first - 30);
  const part = characters.slice(from, from + 60).join("");
  return `${from > 0 ? "…" : ""}${part}${from + 60 < characters.length ? "…" : ""}`;
}

/**
 * The text of a file, and whether its encoding is a guess, so that `isUnusual()` tells something.
 * `unreadable` is the share of its characters that are none in that encoding.
 */
export function decodeFile(bytes: Uint8Array): {
  text: string;
  isGuess: boolean;
  unreadable: number;
} {
  const [decoded, isGuess] = decode(bytes);
  let unreadable = 0;
  if (isGuess && decoded.length > 0) {
    // Each became a question mark, beside those that the file has.
    for (let at = decoded.indexOf("?"); at >= 0; at = decoded.indexOf("?", at + 1)) unreadable++;
    for (const byte of bytes) if (byte === 0x3f) unreadable--;
    unreadable = Math.max(0, unreadable) / decoded.length;
  }
  return { text: decoded.replace(/\r(?!\n)/g, "\n"), isGuess, unreadable };
}

/**
 * The text in a file or page, whichever encoding Japanese text comes in it has.
 * A line that ends in a lone CR ends in LF, since nothing past here splits at CR.
 */
export const decodeText = (bytes: Uint8Array): string => decodeFile(bytes).text;

/** A text whose lines end in LF also where it has a rarer end: that of a page, NEL, or Unicode's two. */
export const endLines = (text: string): string => text.replace(/[\v\f\x85\u2028\u2029]/g, "\n");

/**
 * Whether what came out is no text: a PDF or an RTF, or a file with a NUL near its start, as EPUB,
 * Word and pictures have. A text can have some at its very end.
 */
export const isNoText = (decoded: string): boolean =>
  /^\s*(?:%PDF-|\{\\rtf)/.test(decoded) || /\0[^\0]/.test(decoded.slice(0, 1000));
