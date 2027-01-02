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
/** The one that the published names are from. */
export const JMNEDICT_RELEASE = "3.6.2+20260223124729";

const RELEASES = "https://github.com/scriptin/jmdict-simplified/releases/download";

/** The `dictDate` that a file of a release can have: its day, or the day before if made at night. */
function daysOf(release: string): string[] {
  const [, year, month, day] = /\+(\d{4})(\d{2})(\d{2})/.exec(release)!;
  const at = Date.UTC(Number(year), Number(month) - 1, Number(day));
  return [at, at - 86_400_000].map((time) => new Date(time).toISOString().slice(0, 10));
}

/** KRADFILE has no date. */
export function checkIsOfRelease(data: { dictDate?: string }, file: string, release: string) {
  if (!data.dictDate || daysOf(release).includes(data.dictDate)) return;
  throw new Error(
    `${file} is of ${data.dictDate}, but scripts/lib/jmdict-release.ts names release ${release}, ` +
      `which is of ${daysOf(release)[0]}. Delete the file, and run this again.`,
  );
}

/** Downloads a file of the named release, unless it is cached. Returns where it is unpacked. */
export async function getFromRelease(
  name: "jmdict-eng" | "kanjidic2-en" | "kradfile" | "jmnedict-all",
  release = JMDICT_RELEASE,
): Promise<string> {
  console.log(`  ${name} of jmdict-simplified ${release}`);
  // With the release in its name, or one of another release in the cache would be taken.
  const archive = path.join(CACHE_DIR, `${name}-${release}.json.tgz`);
  const url = `${RELEASES}/${release}/${path.basename(archive)}`;
  await downloadFile(url.replaceAll("+", "%2B"), archive);
  const dir = archive.replace(/\.json\.tgz$/, "");
  // Without what another archive of this name had left there.
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    execFileSync("tar", ["-xzf", archive, "-C", dir], { stdio: "inherit" });
  } catch {
    throw new Error(`${archive} cannot be unpacked. Delete it, and run this again.`);
  }
  const json = fs.readdirSync(dir).find((file) => file.endsWith(".json"));
  if (!json) throw new Error(`There is no JSON file in ${archive}`);
  const file = path.join(dir, json);
  checkIsOfRelease(JSON.parse(fs.readFileSync(file, "utf-8")), archive, release);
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
