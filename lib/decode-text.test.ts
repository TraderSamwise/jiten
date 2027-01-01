import { readFileSync } from "node:fs";
import Encoding from "encoding-japanese";
import { describe, expect, it } from "vitest";
import { decodeFile, decodeText, endLines, isUnusual, unusualPart } from "./decode-text";

const TEXT = "　吾輩は猫である。名前はまだ無い。\r\nどこで生れたかとんと見当がつかぬ。\r\n";
const utf8 = (text: string) => new TextEncoder().encode(text);
const as = (to: "SJIS" | "EUCJP" | "JIS" | "UTF16LE" | "UTF16BE", text = TEXT) =>
  new Uint8Array(Encoding.convert(Encoding.stringToCode(text), { to, from: "UNICODE" }));

describe("decodeText", () => {
  it("reads every encoding that Japanese text comes in", () => {
    expect(decodeText(utf8(TEXT))).toBe(TEXT);
    expect(decodeText(as("SJIS"))).toBe(TEXT);
    expect(decodeText(as("EUCJP"))).toBe(TEXT);
    expect(decodeText(as("JIS"))).toBe(TEXT);
    expect(decodeText(new Uint8Array([0xff, 0xfe, ...as("UTF16LE")]))).toBe(TEXT);
    expect(decodeText(new Uint8Array([0xfe, 0xff, ...as("UTF16BE")]))).toBe(TEXT);
  });

  it.each([
    ["Japanese", TEXT],
    ["a line", "雨が降り出した。"],
    ["a list of words", "駅（えき）\n雨（あめ）\n"],
    ["English", "The station opens at six.\r\n"],
    ["English with other characters", "It’s Émile’s café — at six.\n"],
    ["words without kana", "経済\n中国\n"],
    ["an English word list", "station 駅\nrain 雨\n"],
    ["Greek and a sign", "α波とβ波⚠️の話。\n"],
  ])("reads UTF-16 without a byte order mark: %s", (_what, text) => {
    expect(decodeText(as("UTF16LE", text))).toBe(text);
    expect(decodeText(as("UTF16BE", text))).toBe(text);
    // Cut off in its last character.
    expect(decodeText(as("UTF16LE", text + "x").slice(0, -1))).toBe(text);
  });

  it.each([
    "100円\n200円\n300円\n",
    "りんご100円\nみかん200円\n",
    "第100回",
    "築100年",
    "300万円",
    "ﾘﾝｺﾞ100円",
  ])("does not take digits before a kanji for UTF-16: %j", (text) => {
    expect(decodeText(as("SJIS", text))).toBe(text);
    // 円 alone is also two half-width letters of Shift_JIS.
    if (!/^[築\d]+[円年]/.test(text)) expect(decodeText(as("EUCJP", text))).toBe(text);
  });

  it.each([
    ["it's\n\0", "utf8"],
    ["10\nstation\n\0\0", "utf8"],
    ["お茶、300ml\n\0", "SJIS"],
    ["弁当300本\n弁当200本\n\x1a", "SJIS"],
    ["弁当300本\n弁当200本\0\r\n", "SJIS"],
  ] as const)("does not take a text that was filled up at its end for UTF-16: %j", (text, to) => {
    expect(decodeText(to === "utf8" ? utf8(text) : as(to, text))).toBe(text);
  });

  it("is quick with a file of very many NULs, as a program has", () => {
    const start = performance.now();
    decodeText(utf8("\0".repeat(100_000) + "x"));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("drops a byte order mark", () => {
    expect(decodeText(utf8("\ufeff" + TEXT))).toBe(TEXT);
  });

  it("does not take UTF-8 with a damaged or missing byte for Shift_JIS", () => {
    expect(decodeText(utf8(TEXT + "\ufffd"))).toBe(TEXT + "\ufffd");
    expect(decodeText(utf8("猫である").subarray(0, -1))).toBe("猫であ\ufffd");
  });

  it("reads mostly English text in Shift_JIS", () => {
    const text = "The word is written like this in every edition: 猫\n".repeat(20);
    expect(decodeText(as("SJIS", text))).toBe(text);
  });

  it.each([
    "授業はひと通り済んだが",
    "The word is 二時間前.",
    "The Japanese word for car is 車.",
    "自社",
    "ﾃｽﾄﾉ ﾆｭｰｽ",
  ])("reads a line of Shift_JIS that is also nearly good in another encoding: %s", (text) => {
    expect(decodeText(as("SJIS", text))).toBe(text);
  });

  it("reads any few words of a book in each encoding", () => {
    const book = readFileSync("test/corpus/bocchan.txt", "utf8").replace(/[\s\0-\x7f]+/g, "");
    let read = 0;
    const wrong: string[] = [];
    for (let at = 0; at + 10 <= book.length; at += 7) {
      const text = book.slice(at, at + 10);
      // A few characters of the book are in neither of the older encodings.
      if (new TextDecoder("euc-jp").decode(as("EUCJP", text)) !== text) continue;
      read++;
      if (decodeText(as("SJIS", text)) !== text) wrong.push(`Shift_JIS ${text}`);
      if (decodeText(as("EUCJP", text)) !== text) wrong.push(`EUC-JP ${text}`);
      const cut = decodeText(utf8(text).slice(0, -1));
      if (cut !== `${text.slice(0, -1)}\ufffd`) wrong.push(`cut ${text}`);
    }
    expect(read).toBeGreaterThan(5000);
    expect(wrong).toEqual([]);
  });

  it("reads a list of words without kana in each encoding", () => {
    const book = readFileSync("test/corpus/bocchan.txt", "utf8");
    const words = [...new Set(book.match(/[\u4e00-\u9fff]{2,}/g))].filter(
      (word) => new TextDecoder("euc-jp").decode(as("EUCJP", word)) === word,
    );
    expect(words.length).toBeGreaterThan(1000);
    const wrong: string[] = [];
    for (let at = 0; at + 20 <= words.length; at += 20) {
      const list = words.slice(at, at + 20).join("\n");
      for (const to of ["SJIS", "EUCJP"] as const) {
        if (decodeText(as(to, list)) !== list) wrong.push(`${to} ${list}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it.each(["I don\ufffdt know", "\ufffd"])("keeps damage that UTF-8 spells out: %j", (text) => {
    expect(decodeText(utf8(text))).toBe(text);
  });

  it.each([
    ["German", "Zwölf große Männer übten fröhlich für die schöne Aufführung in Köln. "],
    ["French", "L’été, l’élève était déjà là, à côté du café, où il a goûté la crème brûlée. "],
    ["Russian", "Я кот. Имени у меня пока нет. "],
    ["Korean", "나는 고양이로소이다. 이름은 아직 없다. "],
    ["Japanese", "吾輩は猫である。名前はまだ無い。"],
  ])("loses only the damaged character of a file in %s", (_language, line) => {
    const text = line.repeat(8);
    for (const at of [0, 1, 2].map((n) => text.length - 1 - n * 40)) {
      let place = at;
      while (text.charCodeAt(place) < 0x80) place--;
      const file = utf8(text);
      file[utf8(text.slice(0, place)).length] = 0xff;
      const read = decodeText(file);
      expect(read.startsWith(`${text.slice(0, place)}\ufffd`)).toBe(true);
      expect(read.endsWith(text.slice(place + 1))).toBe(true);
    }
  });

  it("ends a line at a lone CR", () => {
    expect(decodeText(utf8("一\r二\r\n三\n四\r"))).toBe("一\n二\r\n三\n四\n");
  });

  it.each(["\v", "\f", "\x85", "\u2028", "\u2029"])("ends a line at %j", (end) => {
    const text = `一${end}二${end}${end}三`;
    expect(endLines(text)).toBe("一\n二\n\n三");
    // Not in every file: JSON can have some of them in a name.
    expect(decodeText(utf8(text))).toBe(text);
  });

  it("gives nothing for an empty file", () => {
    expect(decodeText(new Uint8Array())).toBe("");
  });

  it("reads every two-byte character that Windows writes", () => {
    const windows = new TextDecoder("shift_jis");
    const wrong: string[] = [];
    let read = 0;
    for (let lead = 0x81; lead <= 0xfc; lead++) {
      if (lead > 0x9f && lead < 0xe0) continue;
      for (let trail = 0x40; trail <= 0xfc; trail++) {
        const bytes = new Uint8Array([0x82, 0xa0, lead, trail, 0x82, 0xa0]);
        const text = windows.decode(bytes);
        if (trail === 0x7f || text.length !== 3 || /[\ufffd\ue000-\uf8ff]/.test(text)) continue;
        read++;
        if (decodeText(bytes) !== text) wrong.push(text[1]);
      }
    }
    expect(read).toBeGreaterThan(7000);
    expect(wrong).toEqual([]);
  });
});

describe("whether a file says what it seems to", () => {
  const isDoubtful = (bytes: Uint8Array) => {
    const { text, isGuess, unreadable } = decodeFile(bytes);
    return isGuess && isUnusual(text, unreadable);
  };
  const hex = (bytes: string) => new Uint8Array(Buffer.from(bytes, "hex"));

  it.each([
    ["Chinese, GB 18030", "c9bdc9cfd3d0d2bbb8f6d0a1b3b5d5bea1a3d4e7c9cfc1f9b5e3c3c5bfaac1cba1a3"],
    ["Chinese, Big5", "a473a457a6b3a440add3a470a8aeafb8a143a6ada457a4bbc249aaf9b67da446a143"],
    ["Korean, EUC-KR", "bbea20c0a7bfa120c0dbc0ba20bfaac0cc20c0d6b4d92e20b9aecc20bfadb8b0b4d92e"],
    ["Russian, Windows", "cce0ebe5edfceae0ff20f1f2e0edf6e8ff20f1f2eee8f220e220e3eef0e0f52e"],
    ["Russian, KOI8", "edc1ccc5ced8cbc1d120d3d4c1cec3c9d120d3d4cfc9d420d720c7cfd2c1c82e"],
    [
      "Italian, Latin 1",
      "4c612063697474e020e8206c6f6e74616e612e205065726368e93f20496c207472656e6f2076657272e0207069f92074617264692c20636f73ec20686120646574746f2e20",
    ],
    [
      "French, DOS",
      "4c6120706574697465206761726520657374207369747582652085206c61206d6f6e7461676e652e204c852d6261732c206c65206361668220612064826a85206665726d822e20",
    ],
    ["French, Latin 1", "4c612067617265206573742073697475e965206cc0e02c206c27e974e92e"],
  ])("is in doubt of %s", (_what, bytes) => {
    expect(isDoubtful(hex(bytes))).toBe(true);
  });

  it("is in no doubt of a Japanese file in any encoding, or of what is surely Unicode", () => {
    for (const to of ["SJIS", "EUCJP", "JIS"] as const) expect(isDoubtful(as(to))).toBe(false);
    for (const text of [
      "車",
      "授業はひと通り済んだが",
      "The word is 二時間前.",
      "東京都\n新宿区\n",
    ])
      expect(isDoubtful(as("SJIS", text))).toBe(false);
    for (const text of [
      "山上有一个小车站。",
      "산 위에 작은 역이 있다.",
      "Здесь станция.",
      "L’été",
      "",
    ])
      expect(isDoubtful(utf8(text))).toBe(false);
    expect(isDoubtful(new Uint8Array([0xff, 0xfe, ...as("UTF16LE", "车站开门了")]))).toBe(false);
  });

  it("is in no doubt of a question in Japanese", () => {
    expect(isDoubtful(as("SJIS", "何? 本当?? どこ???\n"))).toBe(false);
  });

  it("shows the letters that are in doubt, on one line", () => {
    const plain = "The station opens at six every morning, and it closes at ten in the evening.";
    expect(unusualPart(`${plain}\n\n\nJos驕\0 sold`, 0)).toMatch(/^….*evening\. Jos驕 sold$/);
    expect(unusualPart("駅の戸が開く。", 0)).toBe("駅の戸が開く。");
    expect(unusualPart(`${plain} citt??lontana`, 0.1)).toContain("citt??lontana");
    // Not at a question mark that the text has itself.
    expect(unusualPart(`Who is there? ${plain} caf?cr`, 0.1)).toContain("caf?cr");
    expect(unusualPart(`${plain} Perch?`, 0.1)).toContain("Perch?");
    expect(unusualPart("鬱".repeat(59) + "🍜🍜", 0)).toBe(`${"鬱".repeat(59)}🍜…`);
  });

  it("is in no doubt of any part of a book, or of its words without kana", () => {
    const book = readFileSync("test/corpus/bocchan.txt", "utf8").replace(/[\s\0-\x7f]+/g, "");
    const words = [...new Set(book.match(/[\u4e00-\u9fff]{2,}/g))];
    const wrong: string[] = [];
    for (let at = 0; at + 40 <= book.length; at += 40)
      if (isDoubtful(as("SJIS", book.slice(at, at + 40)))) wrong.push(book.slice(at, at + 40));
    for (let at = 0; at + 20 <= words.length; at += 20)
      if (isDoubtful(as("SJIS", words.slice(at, at + 20).join("\n")))) wrong.push(words[at]);
    expect(wrong).toEqual([]);
  });
});
