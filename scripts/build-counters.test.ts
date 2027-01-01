import Database from "better-sqlite3";
import { spawnSync } from "child_process";
import * as fs from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const CSV = `counter_id,counter_kanji,counter_reading,counter_gloss,number,number_kanji,combined_kanji,generated_reading,jmdict_readings,source,notes,verified_reading
2,円,えん,yen; money;coins; et,1,一,一円,いちえん,,generated,,いちえん
`;
let dir: string;
const at = (...parts: string[]) => path.join(dir, ...parts);
const extended = () => fs.readFileSync(at("jiten/assets/dictionary-extended.db"));
const manifest = () => JSON.parse(fs.readFileSync(at("jiten/assets/dict-manifest.json"), "utf8"));
const setManifest = (version: number) =>
  fs.writeFileSync(
    at("jiten/assets/dict-manifest.json"),
    JSON.stringify({ version: 23, extended: { version, sizeBytes: extended().length } }),
  );

/** The script finds its files from its own place, so it runs as a copy. */
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "build-counters-"));
  fs.mkdirSync(at("jiten/assets"), { recursive: true });
  fs.mkdirSync(at("jiten-data"));
  fs.mkdirSync(at("jiten/scripts/lib"), { recursive: true });
  for (const file of ["build-counters", "lib/counter-readings", "lib/extended-version"])
    fs.copyFileSync(path.join(__dirname, `${file}.ts`), at(`jiten/scripts/${file}.ts`));
  for (const file of ["lib/download", "lib/jlpt"])
    fs.copyFileSync(path.join(__dirname, `${file}.ts`), at(`jiten/scripts/${file}.ts`));
  fs.symlinkSync(path.join(ROOT, "node_modules"), at("jiten/node_modules"));
  fs.writeFileSync(at("jiten-data/counter-readings.csv"), CSV);
  const db = new Database(at("jiten/assets/dictionary-extended.db"));
  db.exec(`CREATE TABLE ext_meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO ext_meta VALUES ('version', '4');
    CREATE TABLE counter_readings (counter_id INTEGER, counter_kanji TEXT, counter_reading TEXT,
      counter_gloss TEXT, number TEXT, number_kanji TEXT, combined_kanji TEXT, reading TEXT)`);
  db.close();
  const dictionary = new Database(at("jiten/assets/dictionary.db"));
  dictionary.exec(`CREATE TABLE senses (id INTEGER, entry_id INTEGER, part_of_speech, glosses);
    INSERT INTO senses VALUES (1, 2, '["ctr"]',
      '[{"lang":"eng","text":"yen, money"},{"lang":"eng","text":"coins, etc."}]')`);
  dictionary.close();
  setManifest(4);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function build() {
  const script = at("jiten/scripts/build-counters.ts");
  const { status, stderr } = spawnSync(process.execPath, ["--import", "tsx", script], {
    cwd: ROOT,
    encoding: "utf8",
  });
  expect(stderr).toBe("");
  expect(status).toBe(0);
}

it("raises the version with the counters, and touches nothing without a change", () => {
  build();
  const after = extended();
  expect(manifest()).toEqual({ version: 23, extended: { version: 5, sizeBytes: after.length } });
  const db = new Database(at("jiten/assets/dictionary-extended.db"), { readonly: true });
  const described = db.prepare("SELECT counter_gloss FROM counter_readings").pluck().all();
  db.close();
  expect(described).toEqual(["yen, money; coins, etc."]);
  build();
  expect(extended().equals(after)).toBe(true);
  expect(manifest().extended.version).toBe(5);
  // As after a run that broke off, or with the published manifest taken again.
  setManifest(4);
  build();
  expect(manifest().extended.version).toBe(5);
});
