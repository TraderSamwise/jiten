import Encoding from "encoding-japanese";
import { describe, expect, it } from "vitest";
import { decodeText } from "./decode-text";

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

  it("ends a line at a lone CR", () => {
    expect(decodeText(utf8("一\r二\r\n三\n四\r"))).toBe("一\n二\r\n三\n四\n");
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
