/**
 * Puts the names of JMnedict with the counts of data/name-frequency.tsv into assets/dictionary-extended.db, and raises
 * its version there and in the manifest. If they are in it already, the manifest only takes the version and the size
 * of the file, as after a run that broke off.
 *
 * Usage: yarn build:names
 */
import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { ASSETS_DIR } from "./lib/download";
import { nextExtendedVersion, setExtendedVersion } from "./lib/extended-version";
import { readNameRows, replaceNames } from "./lib/name-rows";

const EXTENDED = path.join(ASSETS_DIR, "dictionary-extended.db");
const MANIFEST = path.join(ASSETS_DIR, "dict-manifest.json");

async function main() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf-8"));
  const next = nextExtendedVersion(EXTENDED, manifest.extended?.version);
  const db = new Database(EXTENDED, { fileMustExist: true });
  const rows = await readNameRows();
  const changes = db.transaction(() => {
    const replaced = replaceNames(db, rows);
    if (replaced) setExtendedVersion(db, next);
    return replaced;
  })();
  console.log(
    changes
      ? `${rows.length} names: ${changes.added} rows new or changed, ${changes.removed} gone.`
      : `The extended data has these ${rows.length} names already.`,
  );
  // Without a change not a byte of it may differ, as it can be the published one.
  if (changes) db.exec("VACUUM");
  db.close();
  const version = changes ? next : next - 1;
  manifest.extended = { version, sizeBytes: fs.statSync(EXTENDED).size };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Extended data: v${version}`);
}

main().catch((err) => {
  console.error("The names were not built:", err);
  process.exit(1);
});
