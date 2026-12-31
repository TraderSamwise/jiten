/**
 * The English Wiktionary's "Glyph origin" for a set of kanji, as plain prose.
 *
 * Wiktionary is CC BY-SA 4.0 (see THIRD_PARTY_NOTICES.md) — the same licence as
 * the dictionary data this build already ships. One request per character, so
 * the sections are cached on disk as they are written there: a re-run costs
 * nothing, also when it is lib/wikitext.ts that changed.
 */
import * as fs from "fs";
import * as path from "path";

import { glyphOriginSection, wikitextToPlain } from "../../lib/wikitext";
import { CACHE_DIR } from "../lib/download";

const CACHE_PATH = path.join(CACHE_DIR, "wiktionary-glyph-sections.json");
const ENDPOINT = "https://en.wiktionary.org/w/rest.php/v1/page/";
const USER_AGENT = "jiten-dictionary-build/1.0 (https://github.com/TraderSamwise/jiten)";
const ATTEMPTS = 6;
/** So many in a row are not about these characters: Wiktionary answers nobody now. */
const GIVE_UP_AFTER = 5;

/** The section of each character asked for so far, or null where the page has none. */
type Cache = Record<string, string | null>;

/** Null only if Wiktionary says so. Throws if it does not answer, however often it is asked. */
async function fetchSection(literal: string): Promise<string | null> {
  let refusal = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const res = await fetch(ENDPOINT + encodeURIComponent(literal), {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(30_000),
    }).catch((err) => err as Error);
    if (res instanceof Error) refusal = res.message;
    else if (res.status === 404) return null;
    else if (res.ok) {
      const { source } = (await res.json()) as { source?: string };
      if (source !== undefined) return glyphOriginSection(source);
      refusal = "an answer without the page";
    } else refusal = `status ${res.status}`;
    if (attempt < ATTEMPTS) await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
  throw new Error(refusal);
}

function readCache(): Cache {
  if (!fs.existsSync(CACHE_PATH)) return {};
  return JSON.parse(fs.readFileSync(CACHE_PATH, "utf-8")) as Cache;
}

/** Whole or not at all: a run can end at any time. */
function writeCache(cache: Cache): void {
  fs.writeFileSync(`${CACHE_PATH}.new`, JSON.stringify(cache));
  fs.renameSync(`${CACHE_PATH}.new`, CACHE_PATH);
}

/**
 * A plain-prose glyph origin per literal, absent for the characters Wiktionary has no section
 * for. Throws, with what it has kept for the next run, if there are any it could not ask about:
 * a gap that is really an outage would be published as if there were nothing.
 */
export async function fetchGlyphOrigins(literals: string[]): Promise<Map<string, string>> {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cache = readCache();
  const missing = literals.filter((literal) => !(literal in cache));
  const failed: string[] = [];

  if (missing.length > 0) {
    // One at a time: of four at once Wiktionary turned one in nine away.
    console.log(`  Fetching ${missing.length} glyph origins from Wiktionary, about 4 a second...`);
    let inARow = 0;
    for (const [i, literal] of missing.entries()) {
      try {
        cache[literal] = await fetchSection(literal);
        inARow = 0;
      } catch (err) {
        console.warn(`    ${literal}: ${(err as Error).message}`);
        failed.push(literal);
        if (++inARow === GIVE_UP_AFTER) break;
      }
      if ((i + 1) % 200 === 0) {
        console.log(`    ${i + 1}/${missing.length}`);
        writeCache(cache);
      }
    }
    writeCache(cache);
  }
  const lacking = literals.filter((literal) => !(literal in cache)).length;
  if (lacking > 0)
    throw new Error(
      `Wiktionary did not answer for ${failed.join("")}, and ${lacking} of ${literals.length} are missing. Run this again: what came is kept.`,
    );

  const out = new Map<string, string>();
  for (const literal of literals) {
    const section = cache[literal];
    const text = section ? wikitextToPlain(section) : "";
    if (text) out.set(literal, text);
  }
  return out;
}
