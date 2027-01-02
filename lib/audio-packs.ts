/**
 * The recordings of the words for the website, in packs of about 16 words: whoever plays one word
 * would otherwise fetch all of them, 198 MB. `scripts/audio-packs.mjs` makes the packs.
 */
export interface AudioPacks {
  /** With a dot and the number of the pack behind it, the address of that pack. */
  url: string;
  count: number;
}

/** By the word alone, so that no list says where it is, and another word moves none. */
export const packOf = ({ url, count }: AudioPacks, entryId: number) => `${url}.${entryId % count}`;

const FIELD = 4;

/** Whether the lengths that it names add up to its own. */
export function isWholePack(pack: ArrayBuffer): boolean {
  if (pack.byteLength < FIELD) return false;
  const view = new DataView(pack);
  const words = view.getUint32(0, true);
  let length = FIELD + words * 2 * FIELD;
  if (length > pack.byteLength) return false;
  for (let i = 0; i < words; i++) length += view.getUint32(FIELD * (2 * i + 2), true);
  return length === pack.byteLength;
}

/** The MP3 of a word, or null if the pack has none. */
export function recordingIn(pack: ArrayBuffer, entryId: number): ArrayBuffer | null {
  const view = new DataView(pack);
  const words = view.getUint32(0, true);
  let start = FIELD + words * 2 * FIELD;
  for (let i = 0; i < words; i++) {
    const at = FIELD + i * 2 * FIELD;
    const length = view.getUint32(at + FIELD, true);
    if (view.getUint32(at, true) === entryId) return pack.slice(start, start + length);
    start += length;
  }
  return null;
}
