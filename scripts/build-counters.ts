/**
 * Puts the counters of jiten-data's counter-readings.csv into assets/dictionary-extended.db, and
 * raises its version there and in the manifest. Does nothing if they are in it already.
 *
 * Usage: yarn build:counters
 */
import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { COUNTER_CSV_PATH, readCounterCsv, replaceCounterReadings } from "./lib/counter-readings";
import { ASSETS_DIR } from "./lib/download";
import { nextExtendedVersion, setExtendedVersion } from "./lib/extended-version";

const EXTENDED = path.join(ASSETS_DIR, "dictionary-extended.db");
const MANIFEST = path.join(ASSETS_DIR, "dict-manifest.json");

const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf-8"));
const rows = readCounterCsv(COUNTER_CSV_PATH);
const db = new Database(EXTENDED, { fileMustExist: true });
const version = nextExtendedVersion(EXTENDED, manifest.extended?.version);
const changes = db.transaction(() => {
  const replaced = replaceCounterReadings(db, rows);
  if (replaced) setExtendedVersion(db, version);
  return replaced;
})();
if (changes) {
  db.exec("VACUUM");
  db.close();
  manifest.extended = { version, sizeBytes: fs.statSync(EXTENDED).size };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
  console.log(
    `${rows.length} counter readings: ${changes.added} new, ${changes.removed} gone. Extended data is v${version} now.`,
  );
} else {
  db.close();
  console.log(`The extended data has these ${rows.length} counter readings already.`);
}
