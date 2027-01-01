import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { CACHE_DIR, downloadFile } from "./download";
import { readWordList } from "./jlpt";

/**
 * The release of jmdict-simplified that words and kanji are built from, and `data/jlpt-words.csv`
 * is made for. See "Regenerating" in data/README.md before you raise it.
 */
export const JMDICT_RELEASE = "3.6.2+20260202123847";

const RELEASES = "https://github.com/scriptin/jmdict-simplified/releases/download";

/** The day a release was made, which its files have as `dictDate`. */
const dayOf = (release: string) =>
  release.replace(/^.*\+(\d{4})(\d{2})(\d{2})\d*$/, (_, ...[year, month, day]) =>
    [year, month, day].join("-"),
  );

/** KRADFILE has no date. */
export function checkIsOfRelease(data: { dictDate?: string }, file: string, release: string) {
  if (!data.dictDate || data.dictDate === dayOf(release)) return;
  throw new Error(
    `${file} is of ${data.dictDate}, but scripts/lib/jmdict-release.ts names release ${release}, ` +
      `which is of ${dayOf(release)}. Delete the file, and run this again.`,
  );
}

/** Downloads a file of the named release, unless it is cached. Returns where it is unpacked. */
export async function getFromRelease(
  name: "jmdict-eng" | "kanjidic2-en" | "kradfile",
): Promise<string> {
  console.log(`  ${name} of jmdict-simplified ${JMDICT_RELEASE}`);
  // With the release in its name, or one of another release in the cache would be taken.
  const archive = path.join(CACHE_DIR, `${name}-${JMDICT_RELEASE}.json.tgz`);
  const url = `${RELEASES}/${JMDICT_RELEASE}/${path.basename(archive)}`;
  await downloadFile(url.replaceAll("+", "%2B"), archive);
  const dir = archive.replace(/\.json\.tgz$/, "");
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "-C", dir], { stdio: "inherit" });
  const json = fs.readdirSync(dir).find((file) => file.endsWith(".json"));
  if (!json) throw new Error(`There is no JSON file in ${archive}`);
  const file = path.join(dir, json);
  checkIsOfRelease(JSON.parse(fs.readFileSync(file, "utf-8")), archive, JMDICT_RELEASE);
  return file;
}

export interface ReleasedWord {
  id: string;
  kanji: { text: string; common: boolean }[];
  kana: { text: string; common: boolean }[];
}

export const isCommonWord = ({ kanji, kana }: ReleasedWord) =>
  [...kanji, ...kana].some(({ common }) => common);

/** Fails with the name of every common word that has no level, and of every listed one that is gone. */
export function checkWordList(words: ReleasedWord[], list: ReturnType<typeof readWordList>) {
  const listed = new Set(list.map(({ id }) => id));
  const released = new Set(words.map(({ id }) => Number(id)));
  const withoutLevel = words.filter((word) => isCommonWord(word) && !listed.has(Number(word.id)));
  const gone = list.filter(({ id }) => !released.has(id));
  if (withoutLevel.length + gone.length === 0) return;
  const describe = (what: string, names: string[]) =>
    names.length > 0 ? `\n\n${what} (${names.length}):\n${names.join(" ")}` : "";
  throw new Error(
    `data/jlpt-words.csv was not made for release ${JMDICT_RELEASE}. ` +
      "Read the words below, and then run `yarn build:jlpt`." +
      describe(
        "Common words without a JLPT level",
        withoutLevel.map(({ kanji, kana }) => (kanji[0] ?? kana[0]).text),
      ) +
      describe(
        "Words of the list that are not in the release",
        gone.map(({ kanji, reading }) => kanji || reading),
      ),
  );
}
