/** Cuts the audio file into packs for the website. `lib/audio-packs.ts` reads them. */
import Database from "better-sqlite3";

/**
 * A prime number: the ids of the words are mostly multiples of ten, which 1,000 packs would share
 * out badly. The 22,575 words make packs of 6 to 26, with 127 KB on average and 212 KB at most.
 * The website's host takes 20,000 files, those of the version before among them.
 */
export const PACKS = 1409;

const uint32 = (...values) => {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32LE(value, i * 4));
  return bytes;
};

/**
 * Pack after pack: the number of its words, the id of each with the length of its recording, and
 * the recordings. The same audio always gives the same packs.
 */
export function* audioPacks(file, count = PACKS) {
  const db = new Database(file, { readonly: true });
  try {
    const wordsOf = db.prepare(
      `SELECT entry_id AS id, audio FROM word_audio WHERE entry_id % ? = ? ORDER BY entry_id, rowid`,
    );
    for (let pack = 0; pack < count; pack++) {
      // Of two readings the first, as phones play it.
      const words = wordsOf.all(count, pack).filter((w, i, all) => w.id !== all[i - 1]?.id);
      yield Buffer.concat([
        uint32(words.length, ...words.flatMap(({ id, audio }) => [id, audio.length])),
        ...words.map(({ audio }) => audio),
      ]);
    }
  } finally {
    db.close();
  }
}
