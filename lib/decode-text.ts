import Encoding from "encoding-japanese";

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

function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return convert(bytes.subarray(2), "UTF16LE");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return convert(bytes.subarray(2), "UTF16BE");

  const utf8 = new TextDecoder("utf-8").decode(bytes);
  if (/\x1b\$[@B]/.test(utf8)) return convert(bytes, "JIS");
  // Text in another encoding has next to nothing that is also good UTF-8, so a few
  // bad bytes among more good ones are damage.
  const bad = utf8.match(/\ufffd/g)?.length ?? 0;
  if (bad === 0) return utf8;
  const good = (utf8.match(/[^\0-\x7f]/g)?.length ?? 0) - bad;
  if (good > bad) return utf8;

  return Encoding.detect(bytes, "EUCJP")
    ? convert(bytes, "EUCJP")
    : convert(withKnownCodes(bytes), "SJIS");
}

/**
 * The text in a file or page, whichever encoding Japanese text comes in it has.
 * A line that ends in a lone CR ends in LF, since nothing past here splits at CR.
 */
export function decodeText(bytes: Uint8Array): string {
  return decode(bytes).replace(/\r(?!\n)/g, "\n");
}
