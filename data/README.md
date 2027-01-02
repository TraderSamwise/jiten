# JLPT Word List (Waller + Audit + Frequency)

A JLPT-level classification for **all 22,575 common JMdict entries** and 15 more, using three data sources in priority order:

1. **Manual audit overrides** — human + LLM reviewed corrections, to Waller misclassifications and to levels that came from frequency
2. **Jonathan Waller's JLPT vocab lists** — community-verified, ~7,738 words
3. **Frequency-based ranking** — fallback for the remaining 13,455 words, N3 at the easiest

## Why a three-layer approach?

Waller's JLPT word lists (~7,738 words after deduplication) are the basis of virtually every free JLPT vocabulary list online. They're community-verified and well-trusted, but contain systematic errors — e.g. common words like 直ぐ (immediately) and 間違う (to make a mistake) classified as N1, or archaic terms like 字引 classified as N5.

The audit layer identifies these misclassifications by comparing Waller's levels against corpus frequency data, then manually reviewing each outlier to determine the correct level. Audit overrides are stored in separate CSV files (`jlpt-audit-*.csv`) for full provenance tracking.

Pure frequency-based ranking covers most entries that are not in Waller's lists, but has inherent corpus biases (fiction/anime over-represents literary vocabulary, under-represents daily-life vocabulary).

## Files

| File               | Description                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| `jlpt-words.csv`   | Final combined JLPT classifications (22,590 entries)                                            |
| `jlpt-audit-*.csv` | Audit override records with reasoning                                                           |
| `word-sets.csv`    | Words that the word lists keep together, in this order, where they stand at the latest, and why |

## File format

`jlpt-words.csv` — a CSV with columns:

| Column           | Description                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `jmdict_id`      | JMdict entry sequence ID                                                                                  |
| `kanji`          | Primary kanji form (empty for kana-only words)                                                            |
| `reading`        | Primary kana reading                                                                                      |
| `jlpt_level`     | Assigned JLPT level (5=N5 easiest, 1=N1 hardest)                                                          |
| `frequency_rank` | Position in our frequency ranking (1=most frequent); empty for a word that JMdict does not mark as common |
| `source`         | `waller`, `audit`, or `frequency` — how the level was assigned                                            |

`jlpt-audit-*.csv` — audit record files with columns:

| Column         | Description                                                       |
| -------------- | ----------------------------------------------------------------- |
| `jmdict_id`    | JMdict entry sequence ID                                          |
| `kanji`        | Primary kanji form                                                |
| `reading`      | Primary kana reading                                              |
| `waller_level` | Original Waller JLPT level, empty if the word is not in his lists |
| `freq_rank`    | Position in frequency ranking                                     |
| `freq_level`   | What frequency data suggests                                      |
| `audit_level`  | Manually determined correct level                                 |
| `reason`       | Brief explanation of the assessment                               |

## Methodology

### 1. Primary source: Waller JLPT vocab

Jonathan Waller's JLPT vocabulary lists, sourced via [mjuhanne/yomichan-jlpt-vocab](https://github.com/mjuhanne/yomichan-jlpt-vocab) (which maps them to JMdict sequence IDs). These cover ~7,738 unique JMdict entries across all five JLPT levels.

When the same JMdict entry appears at multiple levels (e.g. different kanji forms of the same word listed at different levels), the **easiest** (highest-numbered) level is used.

### 2. Audit overrides

Waller's list contains misclassifications that are identified by comparing against corpus frequency data:

- **Finding outliers**: Words where Waller's level disagrees with frequency-derived level by 2+ JLPT levels are flagged for review.
- **Manual review**: Each flagged word is individually assessed considering: actual difficulty, when learners typically encounter it, standard textbook placement, and whether the frequency data is skewed by corpus bias.
- **Provenance**: Each audit round produces a dated CSV file (`jlpt-audit-*.csv`) with the original level, frequency data, audited level, and reasoning. These files are permanent records.

The audit process identified two systematic issues in Waller's data:

- **Waller too hard**: Common words misclassified at N1 (e.g. すぐ, 反応, 間違う) — these are corrected to appropriate levels
- **Waller too easy**: Daily-life vocabulary correctly at N5 despite low corpus frequency (e.g. 鉛筆, 辞書, 切手) — frequency data is biased here, Waller is usually right

**Audit statistics:**

| Round     | Disagreement | Words reviewed | Overrides | Kept as-is |
| --------- | ------------ | -------------- | --------- | ---------- |
| 4-step    | e.g. N1↔N5   | 130            | 53        | 77         |
| 3-step    | e.g. N1↔N4   | 292            | 114       | 178        |
| 2-step    | e.g. N1↔N3   | 1,326          | 347       | 979        |
| **Total** |              | **1,748**      | **514**   | **1,234**  |

A later round, `jlpt-audit-reading.csv`, takes back three judgements that were made for another entry with the same kanji: 分 (ふん) "minute" is N5 and was kept at N1 as a specialized reading, 入る (いる) had been taken for はいる and 難い (かたい) for the suffix -がたい. When an entry is in several files, the last one in alphabetical order counts, also where it returns to Waller's level.

#### The words that frequency had put in N5 and N4

Until December 2026 frequency filled up N5 to 800 words and N4 to 1,500, after Waller and the audit. That gave 1,010 words a basic level that no list gives them, 部隊 and 兵 among them. Measured on the 7,212 words that Waller has, the frequency estimate is two levels or more off for 27%. So all of them were read one by one, as a learner meets them and not by rank, and are in `jlpt-audit-frequency.csv`:

- **First the 484** that the word index of [Tatoeba](https://tatoeba.org/downloads) (CC BY 2.0 FR, used to find them, not copied) has two levels or more harder. エアコン and 迷う stay basic, 部隊, 騎士 and 陛下 do not. With them 殊勝, which came before 首相 for しゅしょう, and two words that go with others.
- **Then the other 524.** Of these 392 are harder now, 124 stay, and 8 are easier, each with its reason: 日本語 and 日本人 are of the first weeks. Two of the 124, 有難うございます and さよなら, became easier after that, as [greetings](#greetings). With them 軌跡 and 使者, which came before 奇跡 and 死者 in kana.
- **Where in doubt, one level harder** rather than three. Partners are alike: 前方 and 後方, 可能 and 可能性, 三人 and 四人.
- **A level also orders words of one spelling.** At N2 主 ぬし lost its furigana to しゅ, at N3 市場 しじょう to いちば, and 脅かす おびやかす to おどかす. And at N3 捲る めくる lost it to まくる, also of a page. So ぬし is N3, and the other three stay N4, though 脅かす and めくる are harder. They can get their own level once the order no longer goes by it.
- **The reader takes a verb of N5 or N4 as basic behind a particle** (`isBasicVerb` in `lookup.ts`), and 176 verbs and adjectives are no longer that. In made-up sentences 彼女はなじむ gives はなじ, 鼻血, then. But pages write these in kanji: of 2,325 places in Tatoeba and old books with such a verb in kana behind a particle, two get a wrong word, くだすった and うすれて, and one a better one.
- **A second reader** judged 100 words of each part without seeing a level. Of the first 53 were the same and 47 one apart, of the second 83 and 17. They then read all of them, and most of what they would change was taken in.

`jlpt-audit-frequency.csv` also has 15 basic words of Waller's lists that JMdict does not mark as common, such as お酒 and おじさん, and that had no level. Four more of N5 and N4 are mix-ups in the numbering and stay without: これ and それ are the interjections there, マッチ is the sports match, and 然る is "a certain". So do Waller's 506 words of N3 to N1 that are not common.

#### Greetings

Waller's lists have おはよう, こんばんは, さようなら and お願いします at N2 and ありがとう at N3, though every course begins with them. So `jlpt-audit-greetings.csv` puts 24 greetings of the first weeks at N5, each in all its forms that are listed, おはよう and おはようございます, and よろしくお願いします, which goes with はじめまして. Only よろしくお願いいたします stays at N3 and 誠にありがとうございます at N2, as in notices and letters. 行ってらっしゃい, おかえり, かしこまりました and おめでとう are N4. ごめんなさい has no level, as JMdict does not mark it as common, but ごめん has.

#### Everyday words that frequency had made too hard

Novels seldom need 電話番号, 中国語 or 行ってきます, so frequency had them at N2 and N1. In December 2026 **2,340 words were looked at**: 299 that Tatoeba has two levels or more easier, and 2,041 of N2 and N1 in groups that everyday life needs, such as dates, languages, food, school, phones and loanwords. 696 of them are easier now, and 61 others that go with them, 十一 with 十二. These 757 are in `jlpt-audit-frequency.csv` too, with the 123 of the 299 that stay and 7 that stay for the order below.

- **Easier only where a learner clearly meets the word earlier**, and N5 and N4 only for what the first two years teach. Tatoeba alone does not decide: its translated sentences have ドル, ボストン and ポンド far more often than a learner does.
- **The other 1,516 are looked at, but not settled.** A second reader judged 60 words that were to stay without seeing a level, and put 11 at N3 or easier, 8 of them two levels easier. Six of the 11 have changed since, but among the rest there must be more like them. Of 40 that were to change, the reader had 39 at their new level or one easier. The last was カラー "collar", taken for "colour", and it stays.
- **Seven would be easier**, but stay because a level also orders words of one spelling: 十四 would come before 重視 for じゅうし, 二回 before 二階, 一軒 before 一件, 菓子屋 before 貸家, １０００ before 一戦, and にんまえ and いちぎょう before ひとまえ and いっこう over 人前 and 一行.

#### Words that JPDB counts with another

`jlpt-audit-reading.csv` also sets eight words that are not in Waller's lists and that JPDB counts with another word (ない, クラブ, 男たち) or only in a rare spelling or use (the others): うち "my home" and the auxiliary ない N5, ２０ and 毎 (まい) N4, クラブ, 男たち and 何分 (なんぷん) N3, -気味 (ぎみ) N2.

The rounds before it saw the `freq_rank` of that time, which was wrong for words that share their kanji with another (see [below](#which-word-a-count-belongs-to)). They have not been repeated with the present ranks.

An additional **2,791 words** have a 1-step disagreement between Waller and frequency (e.g. N3 vs N4). These are not audited — a single level of disagreement is normal variation, and Waller's community-verified levels are trusted in these cases.

Of the 7,212 unique Waller entries (after deduplication), 2,673 agree with frequency exactly, 2,791 disagree by 1 step (trusted), and 1,748 disagree by 2+ steps (all audited). Every Waller entry has been either verified or reviewed.

### 3. Fallback: frequency-based ranking

For the 13,455 common JMdict entries not covered by Waller or audit, JLPT levels are assigned based on combined frequency data:

1. **JPDB frequency list** (primary signal) — frequency rankings from a corpus of anime, novels, visual novels, and other Japanese media. Lemma-based: all conjugations grouped under dictionary form.
   - Source: [MarvNC/jpdb-freq-list](https://github.com/MarvNC/jpdb-freq-list)

2. **JMdict XML frequency tags** (secondary signal) — newspaper frequency data from Mainichi Shimbun (`nf01`-`nf48` tags, plus `ichi1`/`news1` flags). Form-based: each conjugation counted separately.
   - Source: [EDRDG JMdict](https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project)

3. **JMdict (jmdict-simplified)** — the base word list. Only entries tagged as "common" are included.
   - Source: [scriptin/jmdict-simplified](https://github.com/scriptin/jmdict-simplified)

#### Which word a count belongs to

JPDB counts a spelling with a reading: 石 is 1,045th as いし and 11,318th as こく. A count belongs to the entry that has both. Until December 2026 an entry took the best count of its spelling whatever the reading, which put こく, an old unit of volume, in N5 above いし "stone".

The list lacks some readings, because it reads a spelling always the same way: 抱く is always いだく. An entry without a count of its own may take one that belongs to no other entry:

- of its reading written in kana (the counts marked ㋕), as だく has. It says nothing of how often the word is written in kanji, so the newspaper estimate is used if that is better
- of its spelling, if the list has it without a reading (Ｔシャツ) or with one that no entry has

Every entry of JMdict blocks a count, not only the common ones. That leaves ぎりぎり at N1, whose count an uncommon entry shares, but counting only common entries gives ナノ "nano" the count of なの, 鷲 that of わし "I" and 蟻 that of あり. Nor does a word in katakana count as the same one in hiragana: that would give ハイ "high" the count of はい and バレル that of ばれる. Spellings that JMdict lists as irregular or only for search are left out: 二次 (にじ) would take the count of 虹 through one.

A word that is usually written in kana (`uk` in JMdict) takes such a count of its kana in any case: 蛸 is rare and タコ is not.

Otherwise the entry has only the newspaper data. This is where the levels are least sure: 小人 (こびと), 弱音 (よわね) and タイ "tie" are lower than they should be. So are words with a count of only a rare spelling, such as 開ける (ひらける) and イクラ. The words where it was plainly wrong are in `jlpt-audit-reading.csv`.

The rank 183,459 (❌ in the list) means that a spelling is not in the corpus. It is read as a rank like any other. Leaving it out would change 112 levels, and not all for the better.

**POS-aware frequency combination** (fallback entries only):

JMdict newspaper frequency is form-based, so verbs/adjectives are systematically undercounted (食べる ranks ~12,000 because 食べた/食べて are separate entries). JPDB is lemma-based, so 食べる correctly ranks in the top 200.

- **Verbs and adjectives**: pure JPDB frequency rank (JMdict newspaper data ignored)
- **Nouns and other non-inflectable words**: JPDB as primary, with a bounded penalty for words disproportionately common in fiction vs. general usage

**Level assignment** (fallback entries):

All common entries that Waller does not have are sorted by combined frequency rank. Up to place 3,023 they are N3, up to 6,997 N2, and the rest N1, unless they are in an audit file. Those are counted too, so that an audit moves no other word.

### Known limitations

- **Novel/media bias in fallback entries**: JPDB over-represents literary and media vocabulary. This only affects frequency-assigned entries, not Waller or audit entries.
- **Daily-life underrepresentation**: Words common in everyday conversation but rare in fiction are too hard. [2,340 of them were looked at](#everyday-words-that-frequency-had-made-too-hard), not all are settled: シュガー and セールス are N1.
- **No grammar coverage**: JLPT tests grammar patterns as well as vocabulary. This list only covers words.
- **Audit coverage**: All words with 2+ level disagreement between Waller and frequency have been audited (1,748 words across three rounds). Single-level disagreements (2,791 words) are unaudited — Waller is trusted for these.

## Regenerating

If you have the Jiten source code:

```bash
yarn build:jlpt
```

The words are those of one release of [jmdict-simplified](https://github.com/scriptin/jmdict-simplified/releases), the one the published dictionary was built from: `JMDICT_RELEASE` in `scripts/lib/jmdict-release.ts`. This command and `yarn build:db` download it.

To raise it, which no change of the dictionary needs:

1. Change that line, and run `yarn check:jmdict`. It names every common word that has no level in this list yet, and every word of the list that is not in the new release. `yarn build:db` stops at the same check before it deletes anything.
2. Read both. With the release of 28 December 2026 it is 117 words without a level, such as お得 and お客, and 3 that are gone. Of all entries, common or not, 84 are gone and 4,606 new: a word that a user has saved can be among the 84.
3. Carry the entries that are gone over from the published dictionary, so that no saved word loses its entry. The build does not do that yet: it comes with the first newer release.
4. Run `yarn build:jlpt`, which gives the new words their level, and read how the others change. It stops at an audited word that is gone, with that release 就いて (1854750): its row in `jlpt-audit-frequency.csv` has to go first.

The command downloads the Waller CSVs and frequency data (cached in `.cache/`), loads audit override files from `data/jlpt-audit-*.csv`, and writes `data/jlpt-words.csv`.

The newspaper data (`JMdict_e.gz`) is only there as it is today, so a rebuild moves some ranks and a few levels at the edge of N3, N2 and N1. For an audit alone, run the script before and after with the same `.cache/`, and take over only the levels that differ. The ranks in the file are those of December 2026.

Changed levels reach a dictionary that is already built, and the ones on phones, only through a migration, as `db/jlpt-level-corrections.ts` is for version 27. What `jlpt-audit-frequency.csv` and `jlpt-audit-greetings.csv` change has none: it comes with [the published dictionary from version 30 on](../docs/ARCHITECTURE.md#jlpt-levels). A change after that needs a step of its own. The copy of the list in the jiten-data repository is updated by hand.

### The order of the word lists

It goes by the ranking above and by how often Tatoeba has a word, which is in the column `tatoeba` of [`word-frequency.csv`](#word-frequency-word-frequencycsv).

How the order is made from them is in [ARCHITECTURE.md](../docs/ARCHITECTURE.md#built-in-lists).

## License

- **Tatoeba counts**: counted in the sentences and the index of [Tatoeba](https://tatoeba.org), CC BY 2.0 FR
- **JMdict data**: CC-BY-SA 4.0 (Electronic Dictionary Research and Development Group)
- **Waller JLPT vocab**: via [mjuhanne/yomichan-jlpt-vocab](https://github.com/mjuhanne/yomichan-jlpt-vocab)
- **JPDB frequency data**: from [jpdb.io](https://jpdb.io) via [MarvNC/jpdb-freq-list](https://github.com/MarvNC/jpdb-freq-list)
- **This derived list**: CC-BY-SA 4.0

---

# Word frequency (`word-frequency.csv`)

How common each word of `jlpt-words.csv` is. Built into the column `entries.frequency` of the
dictionary, by which search results and the words of a tap in kana are ordered.

| Column      | Description                                                                      |
| ----------- | -------------------------------------------------------------------------------- |
| `jmdict_id` | JMdict entry sequence ID                                                         |
| `kanji`     | Primary kanji form (empty for kana-only words)                                   |
| `reading`   | Primary kana reading                                                             |
| `tatoeba`   | How often Tatoeba's index has the word by itself                                 |
| `frequency` | 650 for the most common word to 50 for the rarest, in hundredths of a JLPT level |

## Why it exists

The JLPT level stood in for it, and says how hard a word is rather than how common: 漢字 is N5 and
感じ N3, but かんじ is mostly 感じ. The scale is that of the levels, so that it can stand in their
place: as many words are at 450 and above as N5 has, at 350 and above as N5 and N4 have, and so on.

## How it is made

A word has a place in three orders, and goes by the mean of the logarithms of the places:

| Weight | Order                                                                                 |
| ------ | ------------------------------------------------------------------------------------- |
| 1/2    | its uses in the Japanese index of Tatoeba, where people chose the word for each piece |
| 1/4    | `frequency_rank` of `jlpt-words.csv`, mostly novels and games                         |
| 1/4    | its JLPT level                                                                        |

Each is wrong in its own way. Tatoeba has 弾く 218 times and 引く 83, novels have 部隊 before 舞台, and
the level is for learners. Tatoeba alone, or only the first two, break more first answers than all
three do, see [reader-lookup-decisions.md](../docs/reader-lookup-decisions.md).

- **A suffix does not count as the word.** 易い is in the index 161 times, 148 of them as in 食べやすい,
  which would put it before 安い. So a word that is also a suffix is left out right behind the stem of a
  verb. Behind a noun it counts, as 先生 of 田中先生 is the word, and a verb always does, as 始める of
  食べ始める, but not 得る うる of なり得る, which inflects as verbs did of old. What is never anything else
  counts everywhere, as たい, にくい and っ放し.
- **Of several words with one spelling** the one counts that the sentence has in kana: 居る is いる where it
  says いた, and 先 is さっき where it says that. Without that it is the common one, then the one usually spelled so, 歯 は and not よわい, which
  is 齢, then the easiest, then the more frequent in the ranking. 博士 counts for はかせ.
- **Words without a level have no frequency**, and stay behind all that have one.
- **The word lists go by the same counts**, see [the order of the word lists](#the-order-of-the-word-lists).
- The counts say little where they are small. 6,319 of the 22,590 words have none and go by the other
  two.

## Regenerating

```bash
yarn build:word-freq <folder> <day>   # counts Tatoeba anew
yarn build:word-freq                  # after a change of a level, with the counts there are
```

`<folder>` holds `jpn_indices.csv` and `jpn_sentences.tsv`, unpacked from
[tatoeba.org/downloads](https://tatoeba.org/downloads). `assets/dictionary.db` is needed to know which
entry a word of the index is. The file was made from the download of 29 December 2026, the same as
`word-costs.ts` of the reader (152,364 sentences, sha256):

```
e66508b18dcab23fa5f8f0fdd5963a8b6586fd3ef16264a5ca23968cb94c1725  jpn_indices.csv
481fdd772754c030b4f6b051c4b5d6e7341a3bf065fa40a6c2c6ca0878f6b097  jpn_sentences.tsv
```

A test fails if the file no longer fits `jlpt-words.csv`. It reaches the app with a published
dictionary only, by version 32.

## License

- **Tatoeba**: [CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/), sentences and index by the contributors of [tatoeba.org](https://tatoeba.org)
- **The other two orders**: see [the JLPT word list](#license)
- **This derived list**: CC-BY-SA 4.0

---

# RTK Primitives (`rtk-primitives.json`)

Per-kanji Heisig keyword, RTK 6th-edition frame number, stroke count, and ordered
**primitive-element decomposition** (each component with its own keyword), plus a
map of the ~244 named primitives. Powers the primitive rendering and mnemonic
markup features.

Regenerate with `yarn build:rtk`, which reads a **local** install of the
"Remembering the Kanji" iOS app Core Data SQLite (default
`/Applications/Kanji.app/Wrapper/Heisig.app/Heisig3.17.sqlite`, override via
`RTK_APP_DB`) — see `scripts/kanji/extract-rtk-app-db.mjs`.

Notes:

- Component `glyph` is only populated for real-font components (real Unicode
  kanji); invented primitives (e.g. 宀 "house") render by keyword and link via
  `primitiveId`, because the app stores them as private-font substitute glyphs.
- **Source data is proprietary** (RTK app / Heisig keywords). The raw DB is not
  committed; only this derived artifact is.

## The course file (`dictionary-course.db`)

The number, keyword and lesson of each kanji (`frames`), the RTK decomposition
(`kanji_primitives`, `primitives`) and a `keyword_synonyms(keyword, synonym)` map: WordNet
synonyms for every RTK keyword (e.g. `house → home, dwelling`). With the map the semantic
auto-linker matches a user's story words against a kanji's primitive keywords **offline**,
without the 117MB extended tier. Synonyms are intentionally broad (no gloss-vocab filter)
since they are matched against arbitrary user wording.

`yarn build:course` made the file out of the dictionary and the strokes database, which had
these before. From then on patch it: `yarn build:course-primitives` puts
`rtk-primitives.json` into it anew, and `yarn build:keyword-synonyms` the synonyms. After
either, the file **and** `dict-manifest.json` (`course.version` + `sizeBytes`) must be
published together.

---

# Counters of nouns (`noun-counters.csv`)

Which counters (助数詞) a noun is counted with: 犬 with 匹, ビール with 杯 and 本. 861 pairs for 742 nouns. Built into the
table `noun_counters` of the dictionary, for the word pages and the counter pages.

| Column       | Description                                                                   |
| ------------ | ----------------------------------------------------------------------------- |
| `jmdict_id`  | JMdict entry sequence ID of the noun                                          |
| `noun`       | One of its spellings, for people                                              |
| `counter_id` | `counter_id` in `counter_readings` of the extended data                       |
| `counter`    | The counter as it is written there: 丁 is also 挺, and 編 is 篇               |
| `place`      | 1 for the usual counter of the noun, 3 at most                                |
| `source`     | Where the pair is found, `+` between several, or `by hand` if in none of them |

## How it is made

No source is good enough by itself, so they only gave the candidates, and every pair was read:

| Source       | What was taken                                                                                                        | Pairs here |
| ------------ | --------------------------------------------------------------------------------------------------------------------- | ---------- |
| `wikipedia`  | the list in the article [助数詞](https://ja.wikipedia.org/wiki/%E5%8A%A9%E6%95%B0%E8%A9%9E) of the Japanese Wikipedia | 65         |
| `wiktionary` | the mark `count=` of the nouns in the English [Wiktionary](https://en.wiktionary.org/)                                | 143        |
| `tatoeba`    | the noun beside a number with the counter, 本を三冊 or 三冊の本, in the sentences of [Tatoeba](https://tatoeba.org/)  | 242        |
| `aozora`     | the same in 100 books of [Aozora Bunko](https://www.aozora.gr.jp/)                                                    | 106        |
| `by hand`    | everyday nouns, five in six of them N5 to N3, for which none of these has the counter                                 | 442        |

- **The sources err.** Of 174 pairs of Wiktionary six were wrong, such as コッペパン with 斤. Counting alone is worse:
  a number stands beside many nouns that it does not count, as in 仕事は三人で.
- **Only what a learner can copy.** Correct but rare pairs are left out, 駕籠 with 挺 and 魚 with 喉. 兎 with 羽 is in, behind
  匹, since every learner is taught it.
- **Two readers.** The second saw only the nouns, their meanings and the counters. Eight pairs on which the two differed
  are out, such as 電車 with 両, which counts its cars, and six nouns have the order of the second. Both readers were
  language models. **No native speaker has read the list.**
- **つ is not in it**, and so neither is 部屋, for which no other counter here is usual.

It reaches the app with a published dictionary only, by version 33.

## License

- **Wikipedia and Wiktionary**: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), by their contributors
- **Tatoeba**: [CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/), sentences by the contributors of [tatoeba.org](https://tatoeba.org)
- **This list**: CC-BY-SA 4.0

---

# Name reading frequency (`name-frequency.tsv`)

How often a Japanese name spelling is actually read a given way, as
`kanji \t kana \t count`. Built into the `names.name_freq` column of
`assets/dictionary-extended.db` and used to rank furigana for names.

## Why it exists

JMnedict lists every reading a spelling has ever taken and ranks none of them.
杏子 offers thirteen — あこ, あん, あんこ, あんず, あんずこ, きょうこ, きょうし,
きようこ, ちょうこ, なつこ, ももこ, ようこ, りょうこ — which score identically,
so the reader printed whichever row SQLite returned first. That was あんず, the
apricot, for a character called きょうこ.

Nothing in JMdict, JMnedict or KANJIDIC separates a reading people use from one
merely recorded, so the ranking has to come from outside.

## How it is derived

Four Wikidata queries, pooled (`scripts/build-name-frequency.ts`):

|                      | pattern                                                        |
| -------------------- | -------------------------------------------------------------- |
| people               | `?h wdt:P31 wd:Q5 ; wdt:P1814 ?kana ; rdfs:label ?l` (lang ja) |
| fictional characters | the same against `wdt:P31/wdt:P279* wd:Q95074`                 |
| given-name items     | `?h wdt:P735 ?gn . ?gn rdfs:label ?gl ; wdt:P1814 ?k`          |
| family-name items    | the same via `wdt:P734`                                        |

Fictional characters are included deliberately: `P31 wd:Q5` is "human" and
excludes every character in every novel, which is the case this exists for.

The first two give a whole-name reading (`まつやま ちはる`) against a label that
is not split the same way (`松山千春`), so the kanji boundary has to be found.
It is found by checking candidates against JMnedict rather than guessed: a split
counts only when the `names` table already holds both halves with those exact
readings, and only when exactly one boundary fits. **This cannot invent a
reading** — it ranks readings JMnedict already lists — and it discards pen names
for free, since 石崎 寿夫 read すしお splits nowhere.

Rows are not deduplicated. Two people really can be called 田中洋子, and
collapsing them would suppress exactly the readings common enough to have
namesakes — the opposite of what is being measured. Deduping on the Wikidata
entity would be strictly better, but selecting it triples the payload and the
large shards stop returning; duplicate items for one person are rarer than
shared names and fall on no particular reading.

## What the counts are not

**Undercounts, not probabilities.** A fifth of the input finds no consistent
split and contributes nothing. Three consequences, all load-bearing:

- **Never compare counts across spellings.** 高遠's 4 and 洋子's 267 say nothing
  about each other. The reader uses them only to order readings of one spelling.
  Name search orders its list by them, where a wrong count only moves a row. The page of a name
  does the same with the other spellings of its reading, and shows the first eight.
- **Nor as parts of a whole.** A person with a name item is counted for it and for the reading of their
  own, and an item with two readings counts for both: 飯塚 has いいずか 83 times by that alone. So the page
  of a name shows no percentages, only which reading has three times as many as the next.
- **Zero is not evidence against a reading**, only the absence of evidence —
  and most readings have none.

## Regenerating

```bash
yarn build:name-freq           # add --refresh to ignore the .cache copies
yarn build:names               # folds it into names.name_freq
```

The first needs `assets/dictionary-extended.db` present, because it validates
against that table. Wikidata is live, so the output drifts with the source;
that is why the derived file is committed and the dump is not. Per-shard
responses are cached under `.cache/name-freq/`.

## License

Wikidata is CC0. The derived counts are CC-BY-SA 4.0 with the rest of this
directory.
