/**
 * Refuses to publish an audio file without audio, which `yarn build:db` writes if it has no
 * GOOGLE_TTS_API_KEY and finds no file. Yarn runs this before `publish:dict`, as `prepublish:dict`.
 */
import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const AUDIO = "dictionary-audio.db";
const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", AUDIO);

function whatIsWrong() {
  let db;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    return db.prepare("SELECT 1 FROM word_audio LIMIT 1").get() ? null : "has no audio in it";
  } catch (err) {
    return `cannot be read (${err.message})`;
  } finally {
    db?.close();
  }
}

// A file that is missing is for publish:dict to say, as for the others.
const wrong = fs.existsSync(file) ? whatIsWrong() : null;
if (wrong) {
  console.log(
    `❌ ${AUDIO} ${wrong}. Nothing uploaded.\n   Take the published one: gh release download v1 --repo TraderSamwise/jiten-data --dir assets --pattern ${AUDIO} --clobber`,
  );
  process.exit(1);
}
