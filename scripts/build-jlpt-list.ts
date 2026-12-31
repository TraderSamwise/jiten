/**
 * Generate JLPT word classifications for all common JMdict entries.
 *
 * Usage: yarn build:jlpt
 *
 * Output: data/jlpt-words.csv
 *
 * Hybrid methodology:
 * 1. Waller JLPT vocab lists (community-verified, ~7,738 words) — primary source
 * 2. Manual audit overrides (data/jlpt-audit-*.csv) — corrections from human + LLM review
 * 3. Frequency-based ranking (JPDB + JMdict nf) — fallback for the rest, N3 at the easiest
 *
 * Algorithm:
 * - Waller entries keep their Waller-assigned JLPT level (unless overridden by audit)
 * - Audit overrides are applied after Waller assignment
 * - Non-Waller entries are sorted by combined frequency rank: the first are N3, the next N2 and
 *   the rest N1, unless an audit says otherwise. Frequency gives no word N5 or N4 any more; the
 *   524 that had it and were not read are in data/jlpt-frequency-kept.csv.
 */

import * as fs from "fs";
import * as path from "path";
import { loadJMdictFrequencies } from "./lib/jmdict-freq";
import { loadNovelFrequencies, matchNovelFrequencies, type EntryForms } from "./lib/novel-freq";
import { CACHE_DIR } from "./lib/download";
import { loadJlptVocab, downloadJlptCsvs, parseCsvLine } from "./lib/jlpt";

const PROJECT_ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(PROJECT_ROOT, "data");
const CSV_PATH = path.join(OUT_DIR, "jlpt-words.csv");
const KEPT_PATH = path.join(OUT_DIR, "jlpt-frequency-kept.csv");

/**
 * Load all audit override files (data/jlpt-audit-*.csv): the levels that differ from Waller's by
 * JMdict ID, and every ID that is in one of the files.
 * When the same ID appears in multiple audit files, the last one wins.
 */
function loadAudits(): { overrides: Map<number, number>; audited: Set<number> } {
  const overrides = new Map<number, number>();
  const audited = new Set<number>();
  const auditFiles = fs
    .readdirSync(OUT_DIR)
    .filter((f) => f.startsWith("jlpt-audit-") && f.endsWith(".csv"))
    .sort(); // process in alphabetical order

  for (const file of auditFiles) {
    const filePath = path.join(OUT_DIR, file);
    const lines = fs.readFileSync(filePath, "utf-8").trim().split("\n");
    // Skip header
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(",");
      const jmdictId = parseInt(cols[0], 10);
      const wallerLevel = parseInt(cols[3], 10);
      const auditLevel = parseInt(cols[6], 10);
      if (isNaN(jmdictId) || isNaN(auditLevel)) continue;
      audited.add(jmdictId);
      if (auditLevel !== wallerLevel) {
        overrides.set(jmdictId, auditLevel);
      } else {
        // A later round can put a word back where Waller has it
        overrides.delete(jmdictId);
      }
    }
    console.log(`   Loaded ${file}: ${lines.length - 1} entries`);
  }

  return { overrides, audited };
}

/** The levels that frequency gave until December 2026 and that nobody has read (data/README.md). */
function loadKept(): Map<number, number> {
  const [, ...lines] = fs.readFileSync(KEPT_PATH, "utf-8").trim().split("\n");
  return new Map(lines.map(parseCsvLine).map(([id, , , , level]) => [Number(id), Number(level)]));
}

/**
 * Up to which place in the order of frequency a word that Waller does not have gets a level, N1
 * being for the rest. Audited words are counted too, so that an audit moves no other word.
 */
const FREQUENCY_LEVELS = [
  { level: 3, upTo: 3_023 },
  { level: 2, upTo: 6_997 },
];

// POS tags to exclude from JLPT classification (archaic/obscene/specialist)
const EXCLUDED_POS = new Set(["archaic", "archaism", "obsolete term", "obscure term"]);

// Misc tags that indicate words to exclude
const EXCLUDED_MISC = new Set([
  "archaic",
  "archaism",
  "obsolete term",
  "vulgar expression or word",
  "derogatory",
  "manga slang",
  "Internet slang",
]);

interface JMdictWord {
  id: string;
  kanji: { text: string; common: boolean; tags: string[] }[];
  kana: {
    text: string;
    common: boolean;
    tags: string[];
    appliesToKanji: string[];
  }[];
  sense: {
    partOfSpeech: string[];
    appliesToKanji: string[];
    appliesToKana: string[];
    related: string[][];
    antonym: string[][];
    field: string[];
    dialect: string[];
    misc: string[];
    info: string[];
    languageSource: unknown[];
    gloss: { lang: string; text: string }[];
  }[];
}

interface JMdictData {
  words: JMdictWord[];
}

interface RankedEntry {
  id: number;
  kanji: string;
  reading: string;
  combinedRank: number;
  jlptLevel: number;
  glosses: string;
  source: "waller" | "frequency" | "audit" | "kept";
}

// JMdict nf ranks massively undercount inflectable words because nf is form-based
// (食べる has low nf but 食べた/食べて/食べました are counted as separate forms)
// JMdict-simplified uses abbreviated POS codes: v1=ichidan, v5*=godan, adj-i, etc.
function isInflectable(word: JMdictWord): boolean {
  return word.sense.some((s) =>
    s.partOfSpeech.some(
      (p) => p.startsWith("v") || p === "adj-i" || p === "adj-ix" || p === "adj-na",
    ),
  );
}

function loadJMdictSimplified(): JMdictData {
  // Find the cached jmdict-eng JSON
  const files = fs
    .readdirSync(CACHE_DIR)
    .filter((f) => f.startsWith("jmdict-eng-") && f.endsWith(".json"));
  if (files.length === 0) {
    throw new Error(
      "No jmdict-eng JSON found in .cache/. Run yarn build:db first to download JMdict data.",
    );
  }
  const jsonPath = path.join(CACHE_DIR, files[0]);
  console.log(`  Loading JMdict simplified: ${files[0]}`);
  return JSON.parse(fs.readFileSync(jsonPath, "utf-8"));
}

function shouldExclude(word: JMdictWord): boolean {
  // Check if ALL senses have excluded POS or misc tags
  return word.sense.every((s) => {
    const hasExcludedMisc = s.misc.some((m) => EXCLUDED_MISC.has(m));
    const hasExcludedPos = s.partOfSpeech.some((p) => EXCLUDED_POS.has(p));
    return hasExcludedMisc || hasExcludedPos;
  });
}

function getPrimaryForm(word: JMdictWord): { kanji: string; reading: string } {
  const kanji = word.kanji.length > 0 ? word.kanji[0].text : "";
  const reading = word.kana.length > 0 ? word.kana[0].text : "";
  return { kanji, reading };
}

function getFirstGloss(word: JMdictWord): string {
  for (const s of word.sense) {
    for (const g of s.gloss) {
      if (g.lang === "eng") return g.text;
    }
  }
  return "";
}

async function main() {
  console.log("=== JLPT Word List Generator (Waller + Frequency) ===\n");

  // 1. Load JMdict simplified to get common entries list + metadata
  console.log("1. Loading JMdict simplified JSON...");
  const jmdict = loadJMdictSimplified();
  const commonWords = jmdict.words.filter(
    (w) => w.kanji.some((k) => k.common) || w.kana.some((k) => k.common),
  );
  console.log(`   ${jmdict.words.length} total entries, ${commonWords.length} common entries`);

  // 2. Load Waller JLPT vocab (primary source)
  console.log("\n2. Loading Waller JLPT vocab...");
  await downloadJlptCsvs();
  const wallerLevels = loadJlptVocab(CACHE_DIR);
  console.log(`   ${wallerLevels.size} entries from Waller`);

  // Print Waller distribution
  const wallerDist = new Map<number, number>();
  for (const level of wallerLevels.values()) {
    wallerDist.set(level, (wallerDist.get(level) ?? 0) + 1);
  }
  for (const level of [5, 4, 3, 2, 1]) {
    console.log(`   N${level}: ${wallerDist.get(level) ?? 0}`);
  }

  // 3. Load JMdict XML frequency data
  console.log("\n3. Loading JMdict XML frequency tags...");
  const jmdictFreq = await loadJMdictFrequencies();

  // 4. Load JPDB frequency data
  console.log("\n4. Loading JPDB frequency data...");
  const jpdbCounts = await loadNovelFrequencies();

  // Search-only and irregular forms (sK, iK, sk, ik) are often another word's
  // spelling: 二次 lists 虹's. A count must not reach a word through one.
  const isRegular = (form: { tags: string[] }) => !form.tags.some((t) => /^[si]k$/i.test(t));
  const entryForms = new Map<number, EntryForms>();
  for (const word of jmdict.words) {
    entryForms.set(parseInt(word.id, 10), {
      kanji: word.kanji.filter(isRegular).map((k) => k.text),
      kana: word.kana.filter(isRegular),
      usuallyKana: word.sense[0]?.misc.includes("uk") ?? false,
    });
  }

  const jpdbFreq = matchNovelFrequencies(entryForms, jpdbCounts);
  const matched = commonWords.filter((w) => jpdbFreq.has(parseInt(w.id, 10))).length;
  console.log(`   ${matched} common entries matched with JPDB frequency`);

  // 5. Compute combined ranks using positional ranking
  // (rank by position within each frequency list, then combine positions)
  console.log("\n5. Computing combined frequency ranks...");

  // Collect all common entries with metadata
  interface EntryData {
    id: number;
    word: JMdictWord;
    jmdictRank: number | null; // raw rank from JMdict XML
    jpdbRank: number | null; // raw rank from JPDB
    jpdbIsLowerBound: boolean;
  }
  const allEntries: EntryData[] = [];
  let excluded = 0;

  for (const word of commonWords) {
    const id = parseInt(word.id, 10);
    if (shouldExclude(word)) {
      excluded++;
      continue;
    }

    const jmFreq = jmdictFreq.get(id);
    const jpFreq = jpdbFreq.get(id);

    allEntries.push({
      id,
      word,
      jmdictRank: jmFreq?.rank ?? null,
      jpdbRank: jpFreq?.rank ?? null,
      jpdbIsLowerBound: jpFreq?.isLowerBound ?? false,
    });
  }

  // Step 1: Sort entries by each signal and assign position ranks
  // JMdict position rank (among entries that have JMdict data)
  const withJmdict = allEntries.filter((e) => e.jmdictRank != null);
  withJmdict.sort((a, b) => a.jmdictRank! - b.jmdictRank!);
  const jmPositionRank = new Map<number, number>();
  for (let i = 0; i < withJmdict.length; i++) {
    jmPositionRank.set(withJmdict[i].id, i + 1);
  }

  // JPDB position rank (among entries that have JPDB data)
  const withJpdb = allEntries.filter((e) => e.jpdbRank != null);
  withJpdb.sort((a, b) => a.jpdbRank! - b.jpdbRank!);
  const jpdbPositionRank = new Map<number, number>();
  for (let i = 0; i < withJpdb.length; i++) {
    jpdbPositionRank.set(withJpdb[i].id, i + 1);
  }

  // Normalize position ranks to [0, 1]
  const totalJm = withJmdict.length;
  const totalJpdb = withJpdb.length;

  let withBoth = 0;
  let jmdictOnly = 0;
  let jpdbOnly = 0;
  let neither = 0;

  const rankedEntries: RankedEntry[] = [];

  for (const entry of allEntries) {
    const jmPos = jmPositionRank.get(entry.id);
    const jpPos = jpdbPositionRank.get(entry.id);

    let combinedRank: number;
    const jmdictOnlyRank = jmPos != null ? 0.3 + (jmPos / totalJm) * 0.7 : 1;

    if (jpPos != null) {
      // JPDB frequency (anime/novels/media) is the primary signal.
      // It's lemma-based (all conjugations grouped under dictionary form),
      // unlike JMdict nf which is form-based and massively undercounts
      // verbs/adjectives (食べる nf=12250 because 食べた/食べて are separate).
      //
      // JMdict nf only used as a penalty for JPDB-only-high words that
      // don't appear in general usage (pure literary/fiction vocabulary).
      const normJp = jpPos / totalJpdb;
      if (jmPos != null) {
        const inflectable = isInflectable(entry.word);
        if (inflectable) {
          // Verbs/adjectives: pure JPDB. JMdict nf is form-based and
          // massively undercounts these (食べる nf=12250 because 食べた/食べて
          // are counted separately). Any JMdict penalty would be noise.
          combinedRank = normJp;
        } else {
          // Nouns/other: penalize literary-skewed words (high JPDB but
          // absent/rare in newspapers). Only positive adjustments (never boost).
          const normJm = jmPos / totalJm;
          const jmPenalty = Math.max(0, Math.min(0.08, (normJm - normJp) * 0.2));
          combinedRank = normJp + jmPenalty;
        }
        withBoth++;
      } else {
        // JPDB only (no newspaper freq) — likely literary/niche, add penalty
        combinedRank = 0.1 + normJp * 0.9;
        jpdbOnly++;
      }
      if (entry.jpdbIsLowerBound) combinedRank = Math.min(combinedRank, jmdictOnlyRank);
    } else if (jmPos != null) {
      // JMdict only (no JPDB match) — use JMdict with penalty
      combinedRank = jmdictOnlyRank;
      jmdictOnly++;
    } else {
      // No frequency data — push to tail
      combinedRank = 1.0;
      neither++;
    }

    const { kanji, reading } = getPrimaryForm(entry.word);
    const glosses = getFirstGloss(entry.word);

    const isWaller = wallerLevels.has(entry.id);
    rankedEntries.push({
      id: entry.id,
      kanji,
      reading,
      combinedRank,
      jlptLevel: 0,
      glosses,
      source: isWaller ? "waller" : "frequency",
    });
  }

  console.log(`   Both signals: ${withBoth}`);
  console.log(`   JMdict only: ${jmdictOnly}`);
  console.log(`   JPDB only: ${jpdbOnly}`);
  console.log(`   No frequency data: ${neither}`);
  console.log(`   Excluded (archaic/obscene): ${excluded}`);

  // Sort by combined rank (lowest = most frequent)
  rankedEntries.sort((a, b) => a.combinedRank - b.combinedRank);

  // 6. Assign JLPT levels — Waller primary, frequency fallback
  console.log("\n6. Assigning JLPT levels...");

  const kept = loadKept();
  rankedEntries
    .filter((entry) => !wallerLevels.has(entry.id))
    .forEach((entry, place) => {
      const byFrequency = FREQUENCY_LEVELS.find(({ upTo }) => place < upTo)?.level ?? 1;
      entry.jlptLevel = kept.get(entry.id) ?? byFrequency;
      entry.source = kept.has(entry.id) ? "kept" : "frequency";
    });

  console.log("\n   Loading audit overrides...");
  const { overrides: auditOverrides, audited } = loadAudits();

  // お酒 is basic, though JMdict does not mark it as common. These have no rank.
  const ranked = new Set(commonWords.map((word) => word.id));
  for (const word of jmdict.words) {
    const id = parseInt(word.id, 10);
    if (!audited.has(id) || ranked.has(word.id)) continue;
    rankedEntries.push({
      id,
      ...getPrimaryForm(word),
      combinedRank: Infinity,
      jlptLevel: 0,
      glosses: getFirstGloss(word),
      source: "audit",
    });
  }

  // Waller entries get their Waller level directly
  let wallerAssigned = 0;
  for (const entry of rankedEntries) {
    const wallerLevel = wallerLevels.get(entry.id);
    if (wallerLevel != null) {
      entry.jlptLevel = wallerLevel;
      entry.source = "waller";
      wallerAssigned++;
    }
  }
  console.log(`   ${wallerAssigned} entries assigned from Waller`);

  // Apply audit overrides (human + LLM reviewed corrections)
  let auditApplied = 0;
  for (const entry of rankedEntries) {
    const auditLevel = auditOverrides.get(entry.id);
    if (auditLevel != null) {
      entry.jlptLevel = auditLevel;
      entry.source = "audit";
      auditApplied++;
    }
  }
  console.log(`   ${auditApplied} entries overridden by audit`);

  const byId = new Map(rankedEntries.map((entry) => [entry.id, entry]));
  const lost = [...audited, ...kept.keys()].filter((id) => !byId.get(id)?.jlptLevel);
  if (lost.length > 0) throw new Error(`Audited, but without a level: ${lost.join(", ")}`);

  // 7. Generate CSV
  console.log("\n7. Writing CSV...");
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const header = "jmdict_id,kanji,reading,jlpt_level,frequency_rank,source";
  const lines = [header];

  for (let i = 0; i < rankedEntries.length; i++) {
    const e = rankedEntries[i];
    // Escape kanji/reading fields for CSV (wrap in quotes if they contain commas)
    const kanjiField = e.kanji.includes(",") ? `"${e.kanji}"` : e.kanji;
    const rank = Number.isFinite(e.combinedRank) ? i + 1 : "";
    const readingField = e.reading.includes(",") ? `"${e.reading}"` : e.reading;
    lines.push(`${e.id},${kanjiField},${readingField},${e.jlptLevel},${rank},${e.source}`);
  }

  fs.writeFileSync(CSV_PATH, lines.join("\n") + "\n");
  console.log(`   Written ${rankedEntries.length} entries to ${CSV_PATH}`);

  // 8. Print summary
  console.log("\n=== Summary ===\n");

  const levelCounts = new Map<number, number>();
  for (const e of rankedEntries) {
    levelCounts.set(e.jlptLevel, (levelCounts.get(e.jlptLevel) ?? 0) + 1);
  }

  const wallerCount = rankedEntries.filter((e) => e.source === "waller").length;
  const auditCount = rankedEntries.filter((e) => e.source === "audit").length;
  const freqCount = rankedEntries.length - wallerCount - auditCount;

  console.log("Distribution:");
  for (const level of [5, 4, 3, 2, 1]) {
    const total = levelCounts.get(level) ?? 0;
    const waller = rankedEntries.filter(
      (e) => e.jlptLevel === level && e.source === "waller",
    ).length;
    const audit = rankedEntries.filter((e) => e.jlptLevel === level && e.source === "audit").length;
    const freq = total - waller - audit;
    console.log(
      `  N${level}: ${total} words (${waller} waller + ${audit} audit + ${freq} frequency)`,
    );
  }
  console.log(
    `  Total: ${rankedEntries.length} words (${wallerCount} waller + ${auditCount} audit + ${freqCount} frequency)`,
  );

  // Show first 20 words per level
  console.log("\nFirst 20 words per level:");
  for (const level of [5, 4, 3, 2, 1]) {
    const words = rankedEntries.filter((e) => e.jlptLevel === level).slice(0, 20);
    console.log(
      `\n  N${level}:`,
      words.map((w) => `${w.kanji || w.reading}(${w.glosses})`).join(", "),
    );
  }

  // Spot-check known problem words
  console.log("\n\nSpot-check (previously misclassified words):");
  const checkWords = [
    "言う",
    "食べる",
    "飲む",
    "行く",
    "見る",
    "書く",
    "読む",
    "大きい",
    "小さい",
    "高い",
    "安い",
    "新しい",
    "町",
    "魚",
    "馬",
    "犬",
    "猫",
    "水",
    "電車",
    "学校",
    "先生",
    "笑う",
    "走る",
    "歩く",
  ];
  for (const target of checkWords) {
    const entry = rankedEntries.find((e) => e.kanji === target || e.reading === target);
    if (entry) {
      console.log(
        `  ${target}: N${entry.jlptLevel} [${entry.source}] (rank #${rankedEntries.indexOf(entry) + 1})`,
      );
    } else {
      console.log(`  ${target}: NOT FOUND`);
    }
  }
}

main().catch((err) => {
  console.error("Build failed:", err);
  process.exit(1);
});
