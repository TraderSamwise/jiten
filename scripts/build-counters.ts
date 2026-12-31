/**
 * Puts the counters of jiten-data's counter-readings.csv into assets/dictionary-extended.db, and
 * raises its version there and in the manifest. If they are in it already, the manifest only
 * takes the version and the size of the file, as after a run that broke off.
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
const next = nextExtendedVersion(EXTENDED, manifest.extended?.version);
const db = new Database(EXTENDED, { fileMustExist: true });
const version = db.transaction(() => {
  const changes = replaceCounterReadings(db, rows);
  console.log(
    changes
      ? `${rows.length} counter readings: ${changes.added} new, ${changes.removed} gone.`
      : `The extended data has these ${rows.length} counter readings already.`,
  );
  const own = changes ? next : next - 1;
  setExtendedVersion(db, own);
  return own;
})();
db.exec("VACUUM");
db.close();
manifest.extended = { version, sizeBytes: fs.statSync(EXTENDED).size };
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
console.log(`Extended data: v${version}`);
