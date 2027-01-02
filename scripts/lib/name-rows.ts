import type Database from "better-sqlite3";
import * as fs from "fs";
import { idOfForm, IS_FIRST_FORM, MOST_FORMS } from "../../lib/name-forms";
import { getFromRelease, JMNEDICT_RELEASE } from "./jmdict-release";
import { loadNameFrequencies } from "./name-frequency";

export interface JMnedictEntry {
  id: string;
  kanji: { text: string }[];
  /** `appliesToKanji` is ["*"], or the spellings that are read so. */
  kana: { text: string; appliesToKanji: string[] }[];
  translation: { type: string[]; translation: { lang: string; text: string }[] }[];
}

/** id, kanji, kana, name_type, translation, category and name_freq. */
type NameRow = [number, string | null, string, string | null, string | null, string, number | null];

const COLUMNS = "id, kanji, kana, name_type, translation, category, name_freq";

function categoryOf(nameType: string | null): string {
  if (/\b(surname|fem|masc|given|person)\b/.test(nameType ?? "")) return "person";
  return /\b(place|station)\b/.test(nameType ?? "") ? "place" : "other";
}

/** One row for each spelling and reading of an entry, as a page looks for 高木 and not for "高木, 髙木". */
export function rowsOfName(entry: JMnedictEntry, counts: ReadonlyMap<string, number>): NameRow[] {
  const nameType = [...new Set(entry.translation.flatMap(({ type }) => type))].join(",") || null;
  const inEnglish = entry.translation
    .flatMap(({ translation }) => translation)
    .filter(({ lang }) => lang === "eng");
  const translation = inEnglish.map(({ text }) => text).join("; ") || null;
  const category = categoryOf(nameType);
  const spellings = entry.kanji.length > 0 ? entry.kanji.map(({ text }) => text) : [null];
  const forms = spellings.flatMap((kanji) =>
    entry.kana
      .filter(({ appliesToKanji: only }) => !kanji || only.includes("*") || only.includes(kanji))
      .map(({ text }) => [kanji, text] as const),
  );
  if (forms.length === 0 || forms.length > MOST_FORMS)
    throw new Error(`Name ${entry.id} has ${forms.length} forms, and there is room for 1 to 20.`);
  return forms.map(([kanji, kana], at) => {
    const count = category === "person" ? counts.get(`${kanji}\t${kana}`) : undefined;
    const id = idOfForm(Number(entry.id), at);
    return [id, kanji, kana, nameType, translation, category, count ?? null];
  });
}

/** Of the release that is named in jmdict-release.ts. */
export async function readNameRows(): Promise<NameRow[]> {
  const file = await getFromRelease("jmnedict-all", JMNEDICT_RELEASE);
  const { words } = JSON.parse(fs.readFileSync(file, "utf-8")) as { words: JMnedictEntry[] };
  const counts = loadNameFrequencies();
  const rows = words.flatMap((entry) => rowsOfName(entry, counts));
  console.log(`  ${words.length} names in ${rows.length} forms, ${counts.size} counts`);
  return rows;
}

export function insertNameRows(db: Database.Database, rows: NameRow[]): void {
  const insert = db.prepare(`INSERT INTO names (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  db.transaction(() => rows.forEach((row) => insert.run(row)))();
}

/** The search in English, which finds an entry once: "Venice" is not ヴェネツィア, ベネチア and two more. */
export function buildNameSearch(db: Database.Database): void {
  db.exec(`DROP TABLE IF EXISTS names_fts;
    CREATE VIRTUAL TABLE names_fts USING fts5(translation, content=names, content_rowid=id);
    INSERT INTO names_fts (rowid, translation) SELECT id, translation FROM names WHERE ${IS_FIRST_FORM};
    INSERT INTO names_fts (names_fts) VALUES ('optimize')`);
}

/** Puts `rows` in the place of the names. Null if they are there already, and nothing was written. */
export function replaceNames(db: Database.Database, rows: NameRow[]) {
  const asText = (row: unknown[]) => JSON.stringify(row);
  const before = new Set(
    (db.prepare(`SELECT ${COLUMNS} FROM names`).raw().all() as unknown[][]).map(asText),
  );
  const added = rows.filter((row) => !before.has(asText(row))).length;
  const removed = before.size - (rows.length - added);
  if (added + removed === 0) return null;
  db.exec("DELETE FROM names");
  insertNameRows(db, rows);
  buildNameSearch(db);
  return { added, removed };
}
