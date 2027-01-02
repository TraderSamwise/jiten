# Dictionary search: decisions

What `db/search.ts` puts first when several words match a query equally well, why, and what
was tried and rejected. Re-opening an entry is fine, but bring a measurement.

The tap in the reader has its own order: [reader-lookup-decisions.md](reader-lookup-decisions.md).

## How to measure a change here

The search is deterministic for a built dictionary, so run `searchDictionary` before and
after on every query and read each one whose first word changed. The figures below come from
the words marked in the Japanese sentences of Tatoeba (`jpn_indices`), which say which
dictionary word each stretch of text is:

- **Queries:** each word as it is written there, in kana, in romaji and in kanji; its
  conjugated forms; its beginnings (two and three kana, four letters); the first meaning of
  the words of levels N5 to N3, and 402 everyday English words picked by hand.
- **Right answer:** the word that the sentences have most often for that text. Only clear
  cases count, where it is at least three times as frequent as the next.
- **By use** weighs a query by the number of times its word occurs.

Limits: the sentences lean towards textbook Japanese, and 彼, 彼女 and 私 alone outweigh
thousands of words. An English query has several good answers and only one of them counts, so
the English figures are useful for comparison and too low taken alone. The queries from the
JLPT lists come from the words that the order prefers, so the ones picked by hand weigh more.

`yarn sweep:search` does this for the queries of `test/search-queries.txt`, where the right words are
written down, and for the first meanings of N5 to N3: run it before and after with `--out`, then
`--diff` lists each query with another first word. Queries of a new kind belong in that file.

`scripts/search.test.ts` says which words come first for the usual queries. CI runs it in the job `dictionary` with
the published dictionary, and only warns if that cannot be downloaded. A dictionary that is not published yet
has to be tested locally: with its two files in `assets/`, `yarn test:dictionary` runs the same tests, and
without them it skips them.

### Examples from before version 32

Two sections name words with the dictionaries of 2026-12-29, where equal matches went by the JLPT level: "Dictionary forms come
before beginnings" and "Small faults". Since [version 32](reader-lookup-decisions.md#how-common-a-word-is-and-no-longer-how-easy) they
go by frequency. 69 of their examples that put one Japanese word before another were tried again. With dictionary 23 all are still so, with 33
55 are. In 14 the other word is first now:

- **Mended:** つづけ 続ける before 続く, おえ 終える before 追う, 溶かせた 溶かす before 溶く (溶かされる and 溶かされた too), しまって 仕舞う before 閉まる, ないた 泣く
  before 鳴く, なした 成す before 為す, 愛して 愛する before 愛す, "uchiwa" 団扇 before 内輪, "koku" 石 before 刻, and "timing", which gives タイミング.
- **Neither better nor worse:** いった and いっている 言う before 行く, 開いて ひらく before あく.
- **Worse:** 抱いて いだく before だく.

The examples in English were not tried, but for "timing".

## Half-width letters become whole ones on a phone too (2027-01-02)

`inOneWidth()` in `lib/one-width.ts` makes ﾊﾟﾝ into パン for the search for words, counters and kanji, for titles and
names in the book lists, for a word said aloud and for the sentence games. It asks for NFKC and then NFC. Hermes, which
runs the app on an iPhone, turns a half-width ﾞ or ﾟ into a mark that joins nothing in NFKC, so ﾊﾟﾝ has three characters
there and no entry is found.

Measured on a Mac in the `hermes` that React Native 0.81.5 brings, against Node 24:

- **All characters to U+2FFFF, and each kana with each mark, in the four forms.** For Japanese only NFKC with a half-width mark
  differs. NFC behind it gives what Node gives. The rest is about five letters that came with Unicode 16.
- **The functions of the app, built for Hermes.** With NFKC alone the search for words, the titles, the spoken word and the games
  differ for ﾊﾟﾝ, ﾃﾚﾋﾞ and the like. With `inOneWidth()` nothing does.
- **NFC and NFD have no fault,** so names of files, what is typed in the games, old kana and the voicing of readings
  stay as they are. So do the notes and pictures of a book, where NFKC only meets digits and the ending of a file's name.

Not measured: Android, where Hermes asks Java for the forms.

Not mended, on any device: the search for names takes ﾔﾏﾀﾞ and ｔａｎａｋａ as they are and finds nothing, and a typed answer in
half-width kana is wrong. A book keeps its half-width letters on the page, and a tap on ﾊﾟﾝ finds nothing. Taps have to be
measured over the corpus before that changes.

`test/normalize-on-iphone.ts` makes Node answer as the phone does, for tests.

## The website has full-text search too (2027-01-01)

The website ran the SQLite that expo-sqlite brings (wa-sqlite, 3.50.3), which has no full-text search, so it found
English words by reading all meanings. It now runs SQLite's own package (`@sqlite.org/sqlite-wasm`, 3.55.0), which
has it. Published dictionaries have the tables for it already, so nothing is built in the browser. All results of 1,094
searches are those of the apps. "train station" has 37 results in place of 39, as in the apps.

| Until the results are there, in ms | Chromium  | Firefox    | WebKit     |
| ---------------------------------- | --------- | ---------- | ---------- |
| dog                                | 946 → 57  | 858 → 226  | 1431 → 241 |
| get                                | 1400 → 42 | 821 → 270  | 1138 → 234 |
| go home                            | 921 → 32  | 2138 → 149 | 511 → 126  |
| post office                        | 394 → 22  | 652 → 134  | 379 → 86   |
| train station                      | 1625 → 17 | 2550 → 118 | 2185 → 64  |
| hot spring                         | 795 → 25  | 404 → 105  | 1441 → 80  |

Measured on a busy machine, with Playwright's browsers on Linux: the median of three rounds, or the slower of two.

- **What it costs.** 139 KB more to download once (287 to 426 KB with brotli), and 5 to 15 MB more memory of about
  300 (Chromium) to 700 (WebKit). Opening the dictionary takes as long as it did.
- **The user's own data stays in the same files.** `official-sqlite.js` in our patch to expo-sqlite gives SQLite
  the same `AccessHandlePoolVFS` as before. In all three browsers a filled `user.db` went from the old SQLite to the
  new one and back, twice, with every row the same. So did one whose page was closed in the middle of a write.
- **The package holds more than it says.** Its `next_stmt` also lists the statements that full-text search keeps for
  itself, which may not be finalized from outside, so `official-sqlite.js` knows its own. What is thrown inside the
  file layer passes straight through SQLite and leaves a half-done transaction, so every call there gives an error code.
  A `locateFile` made where SQLite starts would hold the memory of one that has ended.
- **Where it cannot start, nothing changes.** With a `.wasm` that is missing, cut short, another page or never
  answered, and with a worker that does not start, the website shows what it showed with the old SQLite. `user.db`
  stays as it was, and a reload with the file whole again opens it.
- **Given up: the pool of files that SQLite's package brings** (`opfs-sahpool`). It puts other sums over the names of
  its files, and the SQLite from before would take them for damaged and empty them. With it there is no way back.
- **Given up: a second SQLite for the dictionary alone.** It would be two to keep in step, without a gain.

## One way to search, with full-text search (2027-01-02)

Words, kanji and names had a second search for the website, from when its SQLite had no full-text search: it read all
meanings with `LIKE` and `GLOB`. Nothing runs it any more, so it is gone, and the tests that ran both ways run once.
5,339 searches gave the same words, lists, kanji and names before and after, with dictionaries 33 and 27.

- **Given up: a search where SQLite has no full-text search.** It now fails there. The build of the extended dictionary
  stops too, and no longer leaves the table out.
- **Every dictionary of words and kanji has the tables since version 13 (2026-02-28).** The words' table was there from
  the first. The kanji's came with the kanji index in version 2 (2026-02-11), but version 12, the newest for about an
  hour, was probably without the whole index again, going by its size. The names' table came on 2026-03-01 with the first
  file of names that is downloaded whole. The small dictionary has had the first two since there is one (version 21). One
  without them has no kanji at all: words are found in it, a search for kanji fails as it did before, and the page of the
  dictionary says that it needs an update.
- **Three sections below are about that second search alone** and stay for what they measured: "Synonyms are asked for
  the common words first", "In a phrase the word with the fewest texts is looked for first", and the times of "An outdated
  search stops".

## An outdated search stops (2027-01-01)

A browser runs one statement after the other, and without full-text search an English word took several slow
ones. So the search for "do" made the one for "dog" wait to its end. Now `searchDictionary` asks before each
statement whether the screen still waits for it (`isWanted`), and stops if not: after the next letter, in another
mode and when the page is closed, but not when another tab is opened. `searchNames` does the same, also after a tap
on another group. The statement that is running ends first, as nothing can interrupt it there. What a search finds
is the same.

From the last letter to the result, in seconds, the median of five, and the number of statements that ran:

| Typed               | dog, before | dog, after | walk, before | walk, after | eat, before | eat, after |
| ------------------- | ----------- | ---------- | ------------ | ----------- | ----------- | ---------- |
| All letters at once | 5.9, 15     | 5.0, 15    | 3.9, 15      | 4.5, 15     | 7.3, 15     | 7.0, 15    |
| A letter in 0.25 s  | 10.9, 46    | 6.9, 19    | 12.4, 61     | 7.7, 20     | 13.9, 45    | 7.5, 19    |
| A letter in 0.4 s   | 12.7, 46    | 6.0, 19    | 12.2, 61     | 6.6, 20     | 13.1, 45    | 7.6, 20    |

Measured with the SQLite of the website in Node and dictionary 33, in no browser. The computer had other work, so all
of the times are too long. Before and after took turns, so they can be compared, but for differences as small as those of
the first row, where nothing has changed. The number of statements before does not depend on the computer. The
one after does: the faster it is, the more of an old search has run when the next letter comes.

## Synonyms are asked for the common words first (2027-01-01)

This was the search without full-text search, which is gone. One statement took most of the time of an English word: the one for its synonyms. For "dog" it
looked in all 249,000 meanings for 15 texts, and then took the 200 most common of the words it found. Then it asked
only for the common words, a tenth of all, and that decided what follows:

- **200 common words or more:** that is the answer.
- **50 to 199:** a second statement goes through the others in the order of their ids and stops when there are 200. Words
  that are not common and have no level all have the frequency 0, so that is their order. The 15 that have a level count
  as common here.
- **Fewer than 50** (a quarter of the limit): the one statement as before, for all words. Often few others match
  then, so the second statement would seldom stop early, and it is the slower way to look at everything.

What a search finds is the same: 481 English queries with dictionary 33 and 321 with dictionary 23 gave the same results,
entry for entry, before and after the first version, and 319 and 318 of such queries with the way back to the one statement.

- **Only for one group of texts.** Few words match a phrase, so asking for the common ones first only takes longer: "go
  home" took four times as long that way, and "half past" five times. For phrases see the next section.
- **Only from five texts on** (`MANY_TEXTS`). With fewer, going through all meanings once is faster for most words, those
  with fewer than 50 common matches: 112 against 169 ms in the middle of 21 such words, in Node.
- **Words with few common matches take longer,** because the first statement is then for nothing. In Chromium with the
  website's SQLite, the fastest of 6 to 14 runs of the synonym statements took 100 to 200 ms more for most of these:
  "gentleman" 409 to 549 ms, "toothbrush" 465 to 569, "naturalism" 510 to 701, "hypnosis" 295 to 507.
- **Words with many get faster:** "get" 1,770 to 183 ms, "walk" 2,166 to 282, "dog" 2,407 to 801, "canteen" 479 to 158,
  "umbrella" 531 to 339. The computer was busy for all of these, and medians differed by up to four times between runs.
- **How often the first statement is enough:** for 74 of 149 first meanings of the words of N5 to N3, and for 57 of the 85
  that have 13 texts or more. 200 words in all are there for 129 of them.
- **In a JLPT or own list the limit is 2,000,** so a quarter of it is 500. The app's lists are searched without synonyms, so
  only a phrase of five or more content words could come here.

### Tried and rejected

- **`instr()` for `LIKE`:** the same rows in about three quarters of the time, which is too little.
- **All words in the order of their frequency, in one statement:** it has to sort all of them first, and that alone took
  longer than the common words now take.
- **Always the second statement, from more texts on:** no number of texts is safe. "humanism" with 7 and "magnetism" with 8
  took three to five times as long in Chromium. How many common words match decides it, not how many texts there are.
- **The senses in the order they are stored, so that no sorting is needed:** about one and a half times as long, and one
  sense in each dictionary is out of order.

## In a phrase the word with the fewest texts is looked for first (2027-01-02)

This too was the search without full-text search. Each word of a phrase was looked for in all 249,000
meanings, with its synonyms, and then the entries were kept that have them all. Since this change only the word with the
fewest texts was looked for in all meanings, and the entries it found were asked, one by one, whether they have the other
words too. What was found stayed the same: 238 searches of two words or more gave the same results, entry for entry,
with dictionary 33, and as many with dictionary 23.

In Chromium with the website's SQLite, the statements that changed, with dictionary 33 (processor time, the fastest of two or
three runs; the texts are those of the synonym statement, for all words of the phrase):

| Phrase        | Texts | Before   | After    |
| ------------- | ----- | -------- | -------- |
| go home       | 17    | 3,594 ms | 390 ms   |
| to get angry  | 31    | 6,787 ms | 2,074 ms |
| get married   | 31    | 5,747 ms | 2,879 ms |
| eat out       | 32    | 6,816 ms | 3,624 ms |
| post office   | 32    | 5,675 ms | 3,130 ms |
| train station | 32    | 7,185 ms | 4,079 ms |
| hot spring    | 31    | 6,133 ms | 3,667 ms |
| old man       | 32    | 5,699 ms | 3,831 ms |

- **The gain is greatest where one word has no synonyms,** as "go" has none. Where both have about 15, one of them still has
  to be looked for with all its texts in all meanings, and that is what remains.
- **A word of one letter comes last,** however few texts it has. "i" is in 174,000 of 215,000 entries, and asking all of these
  for the other word takes longer than going through all meanings once. In Node with the website's SQLite, one statement
  of "i think" took 411 ms before, 1,906 with "i" first, and 187 with "i" last; one of "t shirt" 430, 855 and 119.
  In Chromium all changed statements of "i think" went from 4,967 to 3,248 ms, "t shirt" 3,810 to 2,211, "vitamin c" 1,978
  to 652.
- **Frequent words of two letters or more may come first:** the synonym statement of "do business" went from 3,548 to 222 ms.
  "in", "to", "be" and "a" are not looked for at all in a phrase.

## Equal matches are ordered by JLPT level (2026-12-29)

**From version 32 of the dictionary they go by `entries.frequency`**, on the same scale: see
[reader-lookup-decisions.md](reader-lookup-decisions.md#how-common-a-word-is-and-no-longer-how-easy).
What follows holds for older dictionaries, and for everything that is not the level itself.

`entries.priority` looked like frequency and is only length: 80 for a common word of one
character, 65 for two, 60 for three. Common words of the same length all tied and came in the
order of their JMdict number, so は gave 羽, on its side spelling は, before 歯 and the
particle, and the first card of "go" was the board game, not 行く.

Every one of the 22,575 common words has an `entries.jlpt_level`: from a frequency list for
15,355 of them, from the JLPT vocabulary lists for 6,699, and by hand for 521 (see
`source` in `data/jlpt-words.csv`). That is the nearest thing to a frequency that the dictionary has.

`frequencyOf()` is the one place that turns it into SQL: a level is worth 10, the length 0 to 7
within it, and words that are not common stay below all of these, but for the 15 that have a level from version 30 on, such as 伯父さん. Kana, kanji, romaji, conjugated forms and every tier
of the English search use it. It is in the SQL because each of those queries has a `LIMIT`:
one kana begins thousands of words, and an order applied afterwards cannot bring back what was
cut off.

How well a word matches still decides first: all of this is worth less than the step between a
better kind of match and a worse one.

Without the column, as in dictionaries from before version 12, the length decides as it did,
only that romaji no longer looks at the number of meanings. The app replaces those, and the reader's lookup cannot read them either.

### Whole matches need more than the level

`weighSpellings()` corrects the level for words that are spelled exactly as typed, and for the
dictionary forms of what was typed. All of its rules are general; there is no list of words.

| Rule                                                                          | Example                    |
| ----------------------------------------------------------------------------- | -------------------------- |
| Typed in kana, a particle, copula or auxiliary without kanji is above level 5 | と before 戸, は before 歯 |
| Typed in kana, a word usually written in kana gains one level                 | どの is 何の before 殿     |
| Typed in kanji, such a word loses one level                                   | 彼 is かれ, not あれ       |
| Typed in kanji, a mere suffix, prefix or counter has no level                 | 力 is ちから, not りょく   |
| A side spelling of a word has no level                                        | いえ is 家, not いいえ     |
| Between equals, the word with more meanings; in kanji only verbs, adjectives  | いる is 居る before 要る   |

The particles need their own rule because the list has some of them as rare: と is level 1.
The fifth is there because a level describes the word as it is usually written. Without it
the new order put 机 first for 案 and 息子 first for 息.

### Results

These are the figures of this change alone. For conjugated forms the next section has newer ones.
First word right, in % of the queries (by use). "After" is with the levels of dictionary version
27, which gave each word the level of its own reading:

| Query                    |     n | Before      | After       | Won | Lost |
| ------------------------ | ----: | ----------- | ----------- | --: | ---: |
| Kana                     | 2,769 | 89.9 (65.5) | 97.0 (98.8) | 223 |   25 |
| Romaji                   | 2,764 | 90.9 (70.6) | 95.8 (90.2) | 152 |   15 |
| Kanji                    | 2,418 | 98.4 (97.4) | 99.5 (99.6) |  31 |    4 |
| Conjugated, in kanji     | 1,675 | 84.9 (70.1) | 86.1 (71.4) |  25 |    4 |
| Conjugated, in kana      | 1,748 | 71.6 (43.9) | 74.8 (47.3) |  71 |   15 |
| Conjugated, in romaji    | 1,750 | 69.9 (42.7) | 73.1 (46.0) |  70 |   15 |
| English, picked by hand  |   402 | 62.9 (65.0) | 86.1 (78.6) | 101 |    8 |
| English, "to" and a verb |    92 | 67.4 (68.9) | 82.6 (84.5) |  15 |    1 |
| English, N5 to N3        | 3,583 | 76.6 (64.3) | 86.8 (75.6) | 424 |   58 |

The first card has the word in 94.0% of the queries picked by hand (86.3 before) and in 96.5%
of those from N5 to N3 (94.1).

While typing, the word is among the first five:

| Typed        | Before | After | By true frequency |
| ------------ | -----: | ----: | ----------------: |
| Two kana     |   27.7 |  35.1 |              77.7 |
| Three kana   |   75.7 |  78.8 |              96.3 |
| Four letters |   47.5 |  57.6 |              91.8 |

Five levels are coarse: hundreds of words share one. The last column is what a real frequency
rank in the dictionary could reach, and needs a new dictionary.

The levels before version 27 gave 石 as こく, 心 as しん, 米 as べい and 忠実 as まめ. Mending them
moved the figures above by about one point at most. The comparison
with the web below and what was tried and rejected were measured with the old levels. The web
keeps those until the next published dictionary.

The web had no full-text search then and found the English words another way. The Japanese part
was the same code: 11,814 queries in kana and kanji gave exactly the same lists on both. Of
14,278 in letters, 99.0% had the same first word, and the figures above held on the web within
0.1, except for conjugated romaji (71.2 instead of 73.0).

The small dictionary has the same columns and gains as much (kana 81.2 to 88.4, romaji 82.2 to
87.1, English picked by hand 62.9 to 86.1). A search takes up to 0.4 ms longer with full-text search. How long an
English search takes is [below](#time).

### Search inside a list

The JLPT lists are split by the same level, so the limit of an English step would leave out the
low ones as a block: "of" found 6 words of N1 instead of 690. Where a limit cuts something off,
`matchGlosses()` is therefore asked a second time for the words of the list alone. Now all of
them are found, 1,600 for "of". For the broadest queries in a list of 10,575 words that takes up
to twice as long as before (0.15 to 0.3 s on a desktop for "a"). The glosses are read with one
query for each word, up to 12,800 instead of 5,000, which may cost more on a phone.

### Accepted losses

- **Lost with the levels of version 27.** 故郷 gives こきょう before ふるさと, 主 ぬし before
  おも, むね 棟 before 胸, "an" 餡 before 案, しょうちゅう 掌中 before 焼酎, しんじょう 身上 before
  信条.
- **The rarer of two words has the better level.** なく 鳴く before 泣く, たより 頼り before 便り,
  ひなん 避難 before 非難, ゆうかん 夕刊 before 勇敢, してき 私的 before 指摘, おろか 疎か before
  愚か, しょく 食 before 職, かる 駆る before 刈る, しん 心 before 新, へい 兵 before 塀,
  ぶたい 部隊 before 舞台, さつ 札 before 冊, もと 下 before 元.
- **A kana word that is not the likeliest.** かね the particle before 金, おっと "uh-oh" before 夫,
  ああ "like that" before 嗚呼; "ooku" gives オーク before 多く, "chuu" 宙 before 中.
- **Equals.** The number of meanings settles けん 剣 before 件, しょうたい 正体 before 招待, もえる
  萌える before 燃える, なおる 直る before 治る, いらい 依頼 before 以来, じはん 自販 before 時半,
  じゅうだい １０代 before 重大, いっかい 一階 before 一回. In kanji it only does for verbs and
  adjectives: １日 gives ついたち before いちにち. The level puts 抱く だく before いだく.
- **English.** "he" gives そいつ and あいつ before 彼 on the same card, as 彼 is level 4. "story"
  お話 before 話, "telephone" テレホン before 電話, "word" 言 before 言葉, "life" 生涯 before
  生活, "learn" 身につける before 覚える,
  "fire" 放つ before 火, "safe" 大丈夫 before 安全, "if" なら before と.
- **English, N5 to N3.** Another word with the same meaning has a better level. Each query is
  followed by the word that is now first: he 其奴, if なら, only のみ, lovely 愛しい,
  space 空間, life 生涯, word 言, want 欲する, rescue 救出, story お話, that is so
  そうです, evening meal 夕飯, common 尋常, protect 庇う, breakfast 朝ごはん, a year 半年, force 部隊,
  expectation 思惑, pride プライド, miserable 情けない, furthermore 他にも, diligent 忠実, impact
  インパクト, restoration 修復, give up 思い切る, fight 闘争, terrible すっごい, hold in
  one's arms 抱く, accomplish 全うする, guess 憶測, that is to say と言うことは, anyhow 兎もあれ,
  treatment 処遇, memory 見覚え, gold 金色, substance 実体, rope 縄, ghost 妖怪, elevation 高揚,
  bathroom 風呂場, damage ダメージ, illustration イラスト, performance 本番, softly ふわり, deterioration
  劣化, reward 見返り, prince 公爵, recommendation 推奨, this and that そんなこんな, rough ラフ,
  combination コンビ, unreliable 頼りない, shell 砲弾, removal 撤収, moving 転移, sunset 暮れ, vitality
  生命力, tactics 戦法.
- **While typing**, some words leave the first five for commoner ones: "kot" こと (3rd to 12th),
  "tok" とき (2nd to 14th), ちゅ ちゅう (2nd to 11th), "tsuk" つき (2nd to 7th). 221 words enter
  the first five after two kana and 46 leave; after four letters 284 and 51.

### Tests that expected the old order

- **"money"** gives お金 (level 5) before 金 (level 3). The new order is right: お金 is the
  everyday word, and 金 alone can be read きん, "gold".
- **"text"** gives テキスト, whose whole meaning is "text". It gave 条文 and 本文, "text (of a
  law)" and "text (of a book)", only because their spellings are shorter.
- **"women" and "added"** give 女性 and 加える from version 32 on, which are a little more frequent than the easier 女 and 足す
  (484 to 477 and 354 to 308). Each means just that, so both orders are right, and the tests take the one of the dictionary they have.

### Tried and rejected

- **The level alone:** kana 95.9, romaji 95.0, kanji 98.5, but と gave 戸 and 彼 gave あれ,
  and by use kana reached only 76.8 and kanji fell to 92.2.
- **Another gain for words usually written in kana.** Without it kana is 97.1 (98.0 by use), with
  one level 97.1 (98.3), with two 96.9, with three 96.8 and with five 96.6.
- **The number of meanings in place of the length, or on top of the level.** The search for
  romaji had it as up to 20 points, which outweighs a level. In place of the length kana falls to
  96.9: もっとも gives 尤も and もり 守り. Between equals alone it costs a few queries (97.1 to 97.0,
  romaji 96.1 to 95.8) and wins the ones that matter: いる, とる, ひ, こ and かんたん, so 98.3 to
  98.7 by use. Typed in kanji it mends 入る and 得る and breaks 金 and 風, so there it only counts
  for verbs and adjectives.

## Dictionary forms come before beginnings (2026-12-29)

Some examples have turned since: see [Examples from before version 32](#examples-from-before-version-32).

A conjugated form is looked up as the words it can be a form of. These used to rank below every
word that begins with the query, a rule that had never been measured: 言った gave 言ったって and 死んだ
gave 死んだふり, and where the beginnings fill the page the verb was dropped, so した, して and きた
never listed する or 来る. Among the dictionary forms each further rule of the conjugation cost
less than a level or a few more meanings: 続けた gave 続く, 聞こえた gave 聞く.

`addDictionaryForms()` now works like this:

| Rule                                                                                      | Example                          |
| ----------------------------------------------------------------------------------------- | -------------------------------- |
| A common dictionary form is above the beginnings and below the whole matches              | 言った is 言う, した is 下       |
| A rare one stays among the beginnings, by its frequency                                   | かれ is 彼ら before 嗄れる       |
| One conjugation rule less counts for more than any level (60)                             | 続けた is 続ける before 続く     |
| The て inside ～ている hardly counts (5): 貸している needs that rule, 食べている does not | かしている is 貸す before 科する |
| Between forms with as many rules, `weighSpellings()` decides                              | 支えて is 支える before 閊える   |
| There, being usually written in kana is worth six meanings, not a level                   | いった is 行く before 要る       |

### Results

First word right, in % of the queries (by use), with the levels of dictionary version 27:

| Query                 |     n | Before      | After       | Won | Lost |
| --------------------- | ----: | ----------- | ----------- | --: | ---: |
| Conjugated, in kanji  | 1,675 | 86.1 (71.4) | 93.3 (92.9) | 120 |    0 |
| Conjugated, in kana   | 1,748 | 74.8 (47.3) | 85.8 (63.5) | 193 |    2 |
| Conjugated, in romaji | 1,750 | 73.1 (46.0) | 82.7 (60.0) | 170 |    1 |
| Kanji                 | 2,418 | 99.5 (99.6) | 99.6 (99.6) |   1 |    0 |

All other figures of this section are with the levels before version 27, which the web keeps until the
next published dictionary. The losses named below are the same words with both; a few places and counts
differ by one or two. The changes one by one:

| Query                 | Before      | Fewer rules first | Above beginnings | All         |
| --------------------- | ----------- | ----------------- | ---------------- | ----------- |
| Conjugated, in kanji  | 86.0 (71.4) | 87.5 (72.1)       | 91.4 (92.0)      | 93.3 (92.9) |
| Conjugated, in kana   | 74.7 (47.3) | 79.3 (50.2)       | 80.4 (59.7)      | 85.7 (63.5) |
| Conjugated, in romaji | 73.0 (46.0) | 77.3 (48.9)       | 77.5 (56.3)      | 82.7 (60.0) |

`weighSpellings()` alone gives 86.3 in kanji and 75.6 in kana. The first words of plain kana, romaji and English
queries stay as they were, and the lists of all 4,409 English ones are the same.

Some forms belong to two words, such as いった to 言う and 行く, and are not in the table. With all of
them, and each use counted for its own word, kana goes from 43.4% of the uses to 60.8%, and kanji
from 71.1% to 92.5%.

Bare stems (飲み, 食べ) are not among the conjugated queries. 633 of them in kanji and 634 in
kana have their word among the first five in 85.8% and 80.6%, before in 67.6% and 61.7%.

While typing, the word is among the first five:

| Typed         | Before | After | Enter | Leave |
| ------------- | -----: | ----: | ----: | ----: |
| Two kana      |   35.0 |  33.9 |     2 |    29 |
| Three kana    |   78.8 |  77.8 |     2 |    18 |
| Four kana     |   88.1 |  87.6 |     0 |     3 |
| Three letters |   26.0 |  26.0 |     0 |     0 |
| Four letters  |   57.5 |  57.4 |     1 |     5 |

The web gives exactly the same lists for all 13,109 queries in kana and kanji. For conjugated romaji it
has 79.7 (54.4), before 71.2: dictionary forms of romaji are only looked up where English finds nothing,
and the web finds more, as it also looks inside words. 96.3% of these queries have the same first word
on both. The small dictionary goes from 82.7 to 86.0 in kanji, from 73.2 to 81.0 in kana and from
72.0 to 79.3 in romaji. A search takes 0.01 to 0.03 ms longer on a desktop.

A list has every word it had before, for 4,443 queries in a list of 9,450 words. Dictionary forms are now
found in it also where more words begin with the query than the search looks at.

### Accepted losses

- **The commoner of two verbs.** つかない gives 着く (level 5) before 付く (level 4), といて とく "to do in
  readiness" before 解く.
- **Among 61,791 forms** of all common verbs and adjectives, made by rule, 2,717 gain the first place and
  18 lose it: ついていた and 付いていた give 付いてる "to be lucky" before 付く, 引かれた 惹かれる before 引く,
  着けた 付ける before 着く, 除けた 退ける before 除く, 弛めた 緩める before 弛む, 力めた 努める before 力む,
  たかった and たかろう たい before 集る, かなわなく, かなわなくて and かなわなければ 叶う before 敵わない, 溶かせた,
  溶かされる and 溶かされた 溶く before 溶かす, 剥がせた, 剥がされる and 剥がされた 剥ぐ before 剥がす.
- **While typing, the first place** goes from the wanted word to a verb or adjective after 47 beginnings in
  kana (8, 21, 14 and 4 of two to five kana) and 27 in letters. In most of them that is the same word or
  one of its family: よばれ gives 呼ぶ before 呼ばれる. In these it is another word:
  きけ 聞く before 危険, もんだ 揉む before 問題, とけ とく before 時計, いろい 要る before 色々, つめた 詰める before
  冷たい, だいた 抱く before 大体, ふるさ 古い before 故郷, うった 売る before 訴える, わたした 渡す before 私たち,
  すみませ 住む before すみません, すいませ 吸う before すいません, つづけ 続く before 続ける, おえ 追う before 終える, たいて 炊く before 大抵,
  いった 行く before 一体, にた and にたい 似る before に対して, ひて 干る before 否定, はって 張る before 発展,
  おどろい 踊る before 驚いたことに, になって 担う before になって初めて, あらさ 荒い before 粗探し.
- **While typing, these leave the first five** for the forms of verbs (place before and after):
  - after two: いけない (4, 6), いたい (3, 6), いたす (5, 8), うちゅう (5, 8), おいしい (5, 9), おきる (5, 6), かれら (3, 6),
    きたく (5, 7), こぎって (5, 6), これら (5, 6), さけぶ (5, 9), すれば (4, 7), それから (3, 6), それで (5, 8), つぎつぎ (4, 7),
    つめたい (4, 8), とけい (1, 7), なくす (5, 7), なければ (4, 6), なれる (5, 7), のみもの (5, 6), ふける (5, 9),
    ほしょう (5, 6), まちがえる (5, 6), みずうみ (5, 8), みずから (4, 7), みたい (3, 6), もしも (5, 6), よりも (5, 8)
  - after three: あたりまえ (5, 6), いったい (1, 7), いったん (3, 9), うまれつき (4, 6), えんじょ (5, 6), かいてき (2, 6),
    たったいま (2, 8), たとえば (3, 9), ついていく (3, 10), ついてくる (2, 9), どうじに (5, 6), はいたつ (4, 7),
    はなしあう (3, 6), はなしかた (5, 8), ほうりつ (5, 6), もうしこむ (5, 6), もっていく (3, 7), もってくる (2, 6)
  - after four: かえってくる (2, 6), ついていく (1, 9), ましょうか (5, 6)
  - in letters, besides words of these lists: "itari" イタリア (2, 6), "imasu" いますぐ (4, 7), "deki" できごと
    (5, 6), "enji" エンジン (5, 6), "moushi" もうしわけありません (5, 6)

### The reader's new forms of 来る

The rule table is the reader's, and it knows more forms of 来る since JTN-188: そう, まして, まい, ねば and ん
after 来, and 来ず, 来ぬ and 来なく. Of 93 queries, those forms and every beginning of a dictionary word that ends like
one, 26 change, and no list loses a word. 来まして, 来まい, 来ん, 出来ん, きまして and もってきそう found nothing and give
the verb now. 来そう has 来る before 来す, and 出来そう 出来る before 出来す. Where the kana are words as well, 来る joins behind
them: きそう at place 11, こまい at place 5. こねば gives 来る before こね鉢. こん is not a form there, and its
list is the same.

### Not mended

- **A word that is spelled like the form.** した is 下, きた 北, かって 勝手, 降って 下って, 飛んで 飛んで
  "zero", 知らない 知らない "unknown". Whole matches stay first, and the verb now follows them. See the
  last entry below.
- **The level of a word.** しまって gives 閉まる (level 5) before 仕舞う (level 3), すみました 住む before
  済む, とおそう 遠い before 通す, なした 為す before 成す, ないた 鳴く before 泣く, 抱いて だく before いだく, 開いて あく before ひらく.
- **Equals.** 愛して gives 愛す before 愛する, both level 3; いった and いっている 行く before 言う, both level 5.
- **Not in the rule table.** でした does not list です. The table is the reader's.

### Tried and rejected

- **Another cost of a rule:** 5 gives 81.5 in kana, 20 83.2, 30 84.5 and 40 85.1, against 85.7 with
  60 and with 100. It has to be more than the levels are apart.
- **The て inside ～ている for nothing:** 愛している gives 愛す before 愛する. As a full rule, 表している gives
  表する before 表す, and かくしている 画する before 隠す. From 3 to 10 it makes no difference.
- **Rare dictionary forms above the beginnings too:** wins no conjugated query, and while typing two and
  three kana the first five have 33.0 and 76.8 instead of 33.9 and 77.8.
- **Bare stems below the beginnings,** as they are what one types on the way to a longer word: 0.6 more
  after two kana, but only 68.1 and 61.2 of the stems have their word among the first five.
- **A whole level for words usually written in kana,** as for whole matches: いった, which is 言う
  or 行く 2,409 times and never 要る, gives 要る, and so do its other forms (59.4% of the uses in kana for 60.8%). Two levels
  mend しまって and おります and break とった, むいて and かんだ. With nothing at all, いらない
  gives 入る.
- **Common dictionary forms above rare whole matches:** see the end of the next section.

## Small faults (2026-12-29)

Some examples have turned since: see [Examples from before version 32](#examples-from-before-version-32).

Six faults were left over from the first section. Four are mended, each by a general rule:

| Rule                                                                                     | Example                                   |
| ---------------------------------------------------------------------------------------- | ----------------------------------------- |
| "zu" in a conjugated form is ず or づ, and "ji" is じ or ぢ                              | tsuzuita is 続く, it found nothing        |
| A bracket is only a note if the meaning is the query without it, or small words follow   | "this" is not 本年, "this (current) year" |
| Typed in katakana, a common word that is written so gains more than the levels are apart | マイル is the mile before 参る            |
| A word whose meaning is its own reading is not above a commoner word with that reading   | "aki" is 秋 before 安芸, "Aki (province)" |

The last one was put down to the number of meanings, which no longer counts for romaji. The cause was the
English search: "Aki" is a whole match there and gets more than any reading. If no commoner word is read
so, nothing changes: "futon" and "nagoya" are as before. Neither does it for "can", as かん is "kan".

The small words are `STOP_WORDS`: "to rob (someone) of" 奪う and "I want (you, them, etc.) to (do)" 欲しい stay
whole meanings of "rob" and "i want".

### Results

First word right, in % of the queries (by use), with the levels of dictionary version 27:

| Query                    |     n | Before      | After       | Won | Lost |
| ------------------------ | ----: | ----------- | ----------- | --: | ---: |
| Kana                     | 2,769 | 97.0 (98.8) | 97.1 (98.8) |   2 |    0 |
| Romaji                   | 2,764 | 95.8 (90.2) | 96.3 (91.4) |  13 |    0 |
| Kanji                    | 2,418 | 99.6 (99.6) | 99.6 (99.6) |   0 |    0 |
| Conjugated, in kanji     | 1,675 | 93.3 (92.9) | 93.3 (92.9) |   0 |    0 |
| Conjugated, in kana      | 1,748 | 85.8 (63.5) | 85.8 (63.5) |   0 |    0 |
| Conjugated, in romaji    | 1,750 | 82.7 (60.0) | 83.5 (60.3) |  13 |    0 |
| English, picked by hand  |   402 | 86.1 (78.6) | 86.1 (78.6) |   0 |    0 |
| English, "to" and a verb |    92 | 82.6 (84.5) | 83.7 (87.4) |   1 |    0 |
| English, N5 to N3        | 3,583 | 86.8 (75.6) | 87.0 (75.7) |   8 |    0 |

Each rule moves other queries than the rest. While typing two to four kana or letters, no word enters or leaves
the first five.

Wider sets, one for each rule that these hardly touch:

- **づ and ぢ:** of 904 made forms with "zu" or "ji", 833 have their word first, before 710, and none loses
  it. What still finds nothing are ～てください and たい after ～む, which are not in the reader's table.
- **Katakana:** all 4,246 common words whose first reading is wholly in katakana come first for it, before
  4,177. A katakana side reading gains nothing, such as カキ of 牡蠣 and サケ of 鮭.
- **A meaning that is the reading:** there are 1,638 of these, and 32 have another first word now. With macrons
  there are 233, and 3 have. More words that begin with the query are listed then, as fewer are cut off for
  scoring far below the first: "aki" has 50 instead of 4 and "koto" 82 instead of 36.
- **Brackets:** of 304 beginnings of a common word's meaning, one or two words up to its bracket, 78 gave that word first
  and no longer do. Most are mended as "this" is: "reap" 刈る, "yearly" 毎年, "nuclear" not 核実験.

The web gives the same lists for all 11,814 queries in kana and kanji. In letters it takes 0.2 s a search,
so there only the 59 queries with a new first word and 219 others were compared: 277 have the same first
word on both, before 273. With the levels before version 27 and with the small dictionary the Japanese
queries gain as much and lose none. A list has every word it had, and the speed is the same within the noise.

### Accepted losses

- **Words of the language typed in katakana.** Of 2,606 kana queries put into katakana, 24 now give the
  word that is written so: タイ, デモ, ミズ, フル, コレラ, カツ, キット, ママ, イクラ, マン, シャベル, ハイ,
  シンポ, アジ, マイル, カタル, アナ, ヘル, イカ, カム, コンゴ, カブ, ガイ and オタク.
- **The Japanese word that English has too,** behind a commoner one: "koto" 事 before 琴, "kana" かな "I
  wonder" before 仮名, "tabi" 度 before 足袋, "soba" 側 before 蕎麦, "nashi" 無し before 梨, "otaku" お宅 before
  オタク, "mono" もの before モノ, "sen" 千 before 銭, "han" 半 before 藩, "sumi" 隅 before 墨, "tsubo" 壺 before
  坪, "uchiwa" 内輪 before 団扇, "washi" 鷲 before 和紙, "issei" 一斉 before 一世.
- **The start of a longer meaning,** which no longer counts as the whole. Of the 78 above these are the ones
  that got worse: "leaving school" 中退 before 退学,
  "suppose that" 察するに before とする, "injuring" 夜道怪 before スパイク, "student taking" 現役生 before 現役, "checking" セーブ before チェック,
  "asking" 聴取 before 相談, "end of" 月末 before 終わり, "sing of" 歌 before 歌う, "corrections" 刑務官 before
  赤字, "offerings" 供祭 before 布施, "obverse side" 方 before 表,
  "indicates time" 魚板 before を, "superiority and" 先輩 before 甲乙, "extracting" 釣菌 before 搾取, "offer up"
  祈りを捧げる before 上げる.
- **Names and others whose level is wrong for them:** "sendai" 先代 before 仙台, "gifu" 義父 before 岐阜,
  "hanshin" 半身 before 阪神, "kamakura" the snow hut before 鎌倉, "nikkei" 日系 before 日経, "katsura" 鬘
  before 桂, "koku" 刻 before 石, "ichidan" 一団 before 一段, "shingeki" 進撃 before 新劇, and with macrons "kyūshū"
  吸収 before 九州, "daishō" 代償 before 大小 and "kōji" 工事 before 麹. All of these are still on the first page, most in second place.

### Not mended

- **Cut off by the limit.** "go" lists 行く first since the order by level. Left are "timing" without
  タイミング, as the full-text search takes it for "time", and "or" without 又は, 或いは and それとも. They are at
  places 176 to 206, and the first step reads 100. Reading 250 costs up to 150 more
  queries for each search, for two words.
- **A side spelling before the word itself.** The levels mended 秋, 本, 門 and ここ. Left are 好く, which gives
  良く, 代, which gives 世, and あ, which gives 我: words that are not common, or only written so on the side.

- **A bracket before the meaning,** as in "(uncooked) rice", still hides it. Leaving it out as well would win 24
  English queries, such as "rice" 米 and "egg" 卵, and lose 7 and "demo" でも. It is not one of the six faults.

### Tried and rejected

- **A side spelling among the words that are not common:** wins 好く and loses ごみ, 初め, 基, 空けて and
  連れていって, which are side spellings themselves.
- **Hiragana below katakana whenever katakana was typed,** as the other way round: the same 69 common
  words in katakana, but 180 of the 2,606 above are lost, not 24, as rare words count too: ハ, アル, ホン.
  After two and three kana 10 and 3 more words would be among the first five.
- **Only small words after a bracket, or only the meaning without it:** the first alone wins 1 English query
  and not 9, the second alone loses "rob", "exempt" and "i want". Together they
  leave "deprive" at 取り上げる, as it was, where the second alone gives 奪う.
- **English meanings that are the reading for nothing,** also where no commoner word is read so: loses
  "nagoya", "futon", "pin" and "can".
- **Common dictionary forms above rare whole matches.** 降って, 飛んで and 知らない would give the verb, in kanji
  96.4 and in kana 90.5. But 20 plain queries in kana and 14 in kanji lose their first place, such as
  なければ, すごく and 思える, and the rare words that this pushes down are hardly among the queries.
  - Only for the past, the て form and the negative: 94.9 and 88.7. It keeps 29 of the 34, but not
    がいして 概して, 気をつけて (also in kana) and 劣らず (also in kana), and four conjugated forms in kana and two
    in kanji are lost, such as つまらなく 詰まる before つまらない. した stays 下, which is common.
  - Also above common whole matches, for verbs usually written in kana: した gives する, and by use
    kana reaches 82.8. But 11 plain kana queries are lost, among them いぬ 犬, いない 以内, として and
    によって, and while typing いた gives いる before 板.

## An English word is also a form of another (2027-01-01)

Full-text search takes "cat" and "cats" for the same, but not "ate" and "eat", and only "cats" itself
was a whole meaning. So "ate" began with 当て, read ate, "went" with いらした, and "cats" with no cat.

`baseForms()` in `db/english-forms.ts` gives what a word is a form of: a plural, a past, an -ing form or
a possessive by rule, and some 150 words with irregular forms by a table. They are looked for right after the word as typed,
and count nine tenths of it where they are a whole meaning. So a word of its own stays first, such as
"left" 左, "saw" 鋸 and "thinking" 考え, unless its entry is rare or that is one of its later meanings.

A past or an -ing form is one of a verb. So for "looked" only "to look" is a whole meaning, 見る, and the noun
"look" is not. A noun that する makes a verb of is one all the same: "studied" gives 勉強, "study".

Words in -er and -est, and "more", "better", "worst" and the like, count as a form only if no entry has the
word itself as a whole meaning, and then only of adjectives. "cheaper" gives 安い; "letter", "more" and
"snapper" stay as they are.

In a phrase the first word is taken by its base form, as before, now also by the table: "went home" 帰る.

### Results

Right word first, and within the first five, in %, with `yarn sweep:search`:

| Queries                      |    n | 23 before  | 23 after   | 33 before  | 33 after   |
| ---------------------------- | ---: | ---------- | ---------- | ---------- | ---------- |
| Inflected verb               |   62 | 8.1, 16.1  | 75.8, 95.2 | 9.7, 21.0  | 85.5, 96.8 |
| Plural or compared           |   32 | 34.4, 40.6 | 71.9, 93.8 | 34.4, 40.6 | 71.9, 93.8 |
| More than one word           |   85 | 70.6, 88.2 | 70.6, 88.2 | 71.8, 88.2 | 71.8, 88.2 |
| Usual verbs                  |   80 | 81.3, 96.3 | 81.3, 96.3 | 87.5, 96.3 | 87.5, 96.3 |
| Usual nouns                  |   93 | 83.9, 95.7 | 83.9, 95.7 | 90.3, 95.7 | 90.3, 95.7 |
| Usual adjectives             |   56 | 76.8, 87.5 | 76.8, 89.3 | 78.6, 89.3 | 78.6, 91.1 |
| N5, one word                 |  490 | 99.4, 99.6 | 99.4, 99.6 | 99.4, 99.6 | 99.4, 99.6 |
| N4, one word                 |  513 | 94.9, 97.9 | 94.9, 97.9 | 96.9, 97.9 | 96.9, 97.9 |
| N3, one word                 | 2057 | 93.5, 98.3 | 93.5, 98.1 | 92.0, 97.5 | 92.0, 97.3 |
| N5 to N3, two or three words | 1367 | no change  | no change  | no change  | no change  |

Queries in Japanese do not change. Of the romaji of common words six are an English form as well, and the word
is further down with dictionary 33: "made" まで from first to fourth, "ate" 当て and "ran" 欄 to 13th, "men" 面
from fifth to 16th, "chosen" 緒戦 to 11th and "shaken" 車検 to 25th. "are" is no form of "be" here, as it is あれ.

The rule for verbs was measured on a wider set as well: each third past and -ing form of the verbs and する
nouns of N5 to N3, right word first and within the first five, dictionary 33:

| Form                 |   n | Before | Base form as noun or verb | Only as verb | And nouns with する |
| -------------------- | --: | ------ | ------------------------- | ------------ | ------------------- |
| Past, of a verb      | 104 | 3, 18  | 88, 96                    | 98, 101      | 97, 100             |
| Past, of a する noun |  39 | 1, 12  | 31, 36                    | 0, 5         | 32, 36              |
| -ing, of a verb      |  91 | 1, 8   | 50, 67                    |              | 53, 70              |
| -ing, of a する noun |  42 | 1, 7   | 24, 36                    |              | 28, 37              |

### Time

Processor time of a whole search in English on a desktop, which was busy with other work, so only the
comparison is exact. In the middle 30 to 34 ms before and 18 to 20 ms after, with either dictionary. The step
for the base forms is more work, but the meanings of all matches now come with one query instead of one
for each entry. One search in twenty takes over 80 ms, before 150, and the longest 0.8 s: "i" and "one's
heart's content", which begin or hold words that stand in very many meanings. "go" took 50 to 260 ms, before 90 to 390. In Japanese and romaji most take 1 to 10 ms. Nothing was measured on a phone.

Without full-text search, as a browser had it then, each base form was one more pass over all meanings. In Node, the
fastest of five runs: "ate" took 250 ms before and 390 after, still less than "eat" itself with 890. "went
home" took 1.1 s before and after, as the phrase with "go" was looked for already. A browser itself was not measured.

### Accepted losses

- **N3 words that are the plural itself,** in both dictionaries: "trees" no longer has 木々 among the first five but
  木 first, "mountains" has 山 and not 山々, and "tens" has 十 and not 何十. "appearing" has 現れる and not 様.
  These four are the whole loss at N3.
- **"words"** with dictionary 23 has 言, 語 and 単語 before 言葉.
- **"timing"** with dictionary 23 begins with 計る, before it was 来る. タイミング is still cut off, but
  first with 33.
- **A word that is a whole meaning only of rarer entries** comes after its base form: "times" has 時間 first and
  倍 tenth, "returns" 帰る and no longer 収益, "coming" 来る and no longer 到来.
- **Adjectives in -ed and -ing** that are a later meaning of a word, place before and after: "entertaining" 面白い
  (1, 12). "interested" begins with 暑い and has 興味 seventh, as a noun without する is none for the form of a verb.
  So it is with the nouns for "mistaken", "lying", "lied", "surprising" and "wounded". The next section has
  those that are mended, such as "crowded" and "needed".
- **"lay"** has 敷く third, before first.

### Not mended

- "looked" begins with 一見 and 一覧, which are nouns with する, and 見る is fourth. Before it was third with
  dictionary 33 and tenth with 23. "called" begins with と言う.
- "leaves" gives 出る, from "leave". 葉 is the 19th word, with dictionary 23 the 15th. Which one is meant cannot
  be seen from the word.

### Tried and rejected

- **Only "to look" for "looked", without the nouns of する:** "studied" had 勉強 fourth, and of 39 past forms of する
  nouns none had its noun first any more, before 31.
- **Less than nine tenths for a base form.** 0.8 changes nothing but "trees", where 木々 comes back among the
  first five. With 0.7, of the words in a sample that are themselves a meaning 13 more are first, such as plurals,
  but of the past and -ing forms of verbs 11 fewer.
- **"more" as a form of "many" and "much",** without looking whether it is a meaning itself: もっと fell from
  second to eleventh.

## An easy word comes before those for the base form (2027-01-01)

A base form counts nine tenths of the word as typed, and the same for every entry that has it. So "crowded"
began with 込む and eight more for "to crowd", and 賑やか, one of whose meanings is "crowded", was tenth. And
シューズ, which means "shoes", was ahead of 靴, which means "shoe".

`withEasyWordFirst()` in `db/search.ts` puts one entry first if the search is a single word that has a base form:

- **For a form of a verb in -ed or -ing** the best adjective of N5 or N4 that has the word itself as a whole
  meaning in its first sense, unless the first entry has the word as a meaning too: "crowded" 賑やか,
  "delighted" 嬉しい, "needed" 必要, "hated" 嫌い. A noun that is an adjective only with の is none.
- **For a plural** the best noun whose very first meaning is the singular: "shoes" 靴, "friends" 友達, "birds" 鳥.
  It has to be easier than the first entry and than each that means just the plural, so "savings" keeps 貯蓄 and
  貯金. And the first entry must not mean the singular itself. A word without a level counts as the hardest.

The JLPT level says what is easy, and not `entries.frequency`, which dictionary 23 does not have: by that 賑やか,
of N5, counts less than the average word of N4.

### Results

The 1,240 past and -ing forms of the verbs and する nouns of N5 to N3, and the plurals of their nouns that find
anything (2,603 with dictionary 23, 3,043 with 33). How many have their verb or noun first, and within the
first five:

| Form                 | 23 before  | 23 after   | 33 before  | 33 after   |
| -------------------- | ---------- | ---------- | ---------- | ---------- |
| Past, of a verb      | 279, 303   | 275, 303   | 288, 305   | 286, 305   |
| -ing, of a verb      | 188, 251   | 184, 250   | 192, 254   | 189, 254   |
| Past, of a する noun | 292, 314   | 290, 312   | 276, 307   | 275, 306   |
| -ing, of a する noun | 281, 305   | 280, 304   | 266, 297   | 265, 296   |
| Plural               | 1905, 2447 | 1952, 2458 | 2120, 2832 | 2171, 2843 |

Of the forms, 424 are a whole meaning of another word of N5 to N3 as well. That word is first for 28 of them,
before 5, with dictionary 23, and for 20, before 4, with 33.

With `yarn sweep:search`, in %. All other kinds of queries stay as they were:

| Queries            |    n | 23 before  | 23 after   | 33 before  | 33 after   |
| ------------------ | ---: | ---------- | ---------- | ---------- | ---------- |
| Plural or compared |   32 | 71.9, 93.8 | 84.4, 93.8 | 71.9, 93.8 | 84.4, 93.8 |
| N4, one word       |  513 | 94.9, 97.9 | 94.5, 97.5 | 96.9, 97.9 | 96.5, 97.5 |
| N3, one word       | 2057 | 93.5, 98.1 | 93.0, 97.9 | 92.0, 97.3 | 91.6, 97.1 |

The time of a search does not change beyond the noise: 7.5 to 8.8 ms in the middle of the sweep, before and after.

### Accepted losses

- **Words of N4 and N3 that are the plural itself** are no longer first: "people" 人々 (only with dictionary 33),
  "children" 子供たち, "men" 男たち, "things" 物事, "books" 図書, "shoes" シューズ, "minutes" 分間, "accessories" 小物
  and "spirits" テンション, and with dictionary 23 also "memories" 思い出, "congratulations" おめでとう御座います
  and "ruins" 廃墟. These are the whole loss at N4 and N3. The word for one is first instead, and the plural has
  the second card. For "ruins" 破滅, "memories" 見覚え and "spirits" 気 that is the worse answer.
- **Plurals with a meaning of their own** that is not of N4 or N3 are not in that table, and count as a gain in the
  one before it: "necessities" begins with 必要性 and no longer 必需品, "directions" with 方 and has 道順 and 指示 further
  down, and "scales" with 鱗 and no longer 秤.
- **Forms that no longer have their verb first,** of the verbs of N5 to N3: "desiring" 欲しい, "disgusting" 気持ち悪い,
  "hated" 嫌い, "loving" 大好き, "occupied" 忙しい, "resembling" みたい and "skilled" 上手い or 上手, and with
  dictionary 23 also "accomplished" 堪能, "polished" 上品, "reserved" 控えめ and "staggering" ふらふら. Of rarer verbs
  there are some more, such as "imposing" 立派 and with dictionary 23 "threatening" 不穏.

### Not mended

- **"entertaining"** has 面白い 12th, as it is a meaning of its third sense, and **"interested"** 興味 seventh, as no
  entry has that very meaning. So it is with "surprised".

### Tried and rejected

How many of the 1,240 past and -ing forms lose their first place to another word:

| Which word comes first                                       |  23 |  33 |
| ------------------------------------------------------------ | --: | --: |
| Any of N5 to N3 that has the word as a whole meaning         |  89 |  58 |
| Only adjectives                                              |  36 |  27 |
| Only adjectives, in their first sense                        |  19 |  16 |
| Only adjectives of N5 and N4, in their first sense, as it is |  11 |   7 |

- **The same word second and not first:** no form loses its first place. But the page puts the entries together
  by their meaning, so 賑やか would stand behind all those for "to crowd".
- **Every irregular form as well:** "broken" gave 駄目 and no longer 壊れる.
- **For a plural, any word that has the singular as a meaning,** and not only a noun: "goods" いい, "blues" 青い,
  "parts" 別れる, "paints" 塗る.
- **For a plural, a noun that has the singular as any meaning of its first sense:** "resources" gave 仕方.
- **For a plural, a noun that is easier than only the first entry:** "goods" gave 為, "customs" 通例, "provisions" 支給
  and "savings" セーブ. As it is, "waters" has 水域 first and not 水, and "others" 余人 and not 他.

## A text with no entry of its own shows its first word (2027-01-01)

A search took the text only as a whole. So 東京に行く and たべてください found nothing, and 猫が found nothing
but the proverb 猫が顔を洗うと雨が降る.

`findFirstWord()` in `db/search.ts` asks the reader for the word the text begins with, by `autoLookupWithOffset()` at
its first character, with the 20 characters that the reader sends. So the search cuts no word and undoes no
ending by itself. The entries of that word come first, and the page says so: "No entry for the whole text.
Results for 東京:". A screen reader is told the same before the number of results.

A list that has an entry for the text never changes. Otherwise it is not known if the text is complete, still
being typed or misspelled, so it depends on what was found for the whole text:

- **Nothing, and the text has kanji:** the first word.
- **Nothing, and the text is in kana alone:** the first word if it has two letters or more and a particle,
  ください or a punctuation mark comes behind it.
- **Only longer entries, and the text has kanji:** the first word if no more than a particle or です is left, as
  in 猫が, with 猫 before the proverb. But not if one of the entries is a verb, an adjective or a noun with する that
  goes on in kana: 動か is the beginning of 動かす, and not 動 and a particle.
- **Only longer entries, in kana alone:** no first word.

If the text begins with a name that is no word, the page shows that name with its reading, as a search in the mode
"names" does, below the same line: "No entry for the whole text. Results for 田中:". `findFirstWord()` had that
name from the reader and dropped it, as it has no entries, so 田中さんが来た。 and 井上一郎は東京へ行った。 found
nothing at all. Two rules go with it:

- **What follows must allow a name.** That is a title, a particle or です, or for names of two letters or more
  anything but hiragana and endings such as たち, しか and みたい. 追込た and 読って are verbs gone wrong, though 追込
  and 読 are names. A name in katakana is not cut: エリザ is a name, but not in エリザベスは.
- **A person whom the names have in full comes before a first word of one letter,** as 曹操 before 曹 and 三島由紀夫
  before 三, if what follows allows it. But not a name that ends in a number: 床一 is somebody, but not in 床一面に.

If the reader reads the whole text as one word, as 行きはじめる for 行き始める, its entries are shown without
that line. With the small dictionary the page also says that only common words are there, as it does below
"No results found": 鰯雲 is not in it, and then shows 鰯.

### Results

Right word first, and within the first five, in %, with `yarn sweep:search`, which gives the same figures with
dictionaries 23 and 33:

| Queries                          |   n | Before     | After        |
| -------------------------------- | --: | ---------- | ------------ |
| Inflected, as it is pasted       |  30 | 76.7, 76.7 | 100.0, 100.0 |
| A word with what follows it      |  11 | 18.2, 18.2 | 100.0, 100.0 |
| A sentence, its first word       |   6 | 0.0, 0.0   | 100.0, 100.0 |
| Full width, half width and signs |  12 | 58.3, 75.0 | 75.0, 91.7   |
| Slips in Japanese                |  18 | 16.7, 27.8 | 16.7, 27.8   |

No other query changes, in English, romaji or Japanese.

These queries are few and picked by hand, so the rule was also run on words drawn from dictionary 33:

| Text                                         |     n | Shows a first word |
| -------------------------------------------- | ----: | -----------------: |
| Each beginning of common words, in kana      | 1,931 |                  0 |
| The same in kanji                            |   698 |                  3 |
| Each beginning of rare words, in kana        | 3,233 |                  0 |
| The same in kanji                            | 1,424 |                 32 |
| A word of N5 to N3 in kanji, with a particle |   503 |                495 |
| The same, with the rest of a sentence        |   503 |                499 |
| A word of N5 to N3 in kana, with a particle  |   600 |                462 |
| The same, with the rest of a sentence        |   600 |                594 |

The 35 beginnings are a word and a particle themselves, such as 背が of 背が高い, and their list goes on with the
longer entries. Of the 2,050 in the last four rows that show a word 79 begin with another entry than the word
drawn, mostly one that is written or read the same: しんちょう 慎重 and not 身長.

Typing the 2,169 beginnings of words with a level that have kanji and end in kana was counted by itself. 168
show a first word, and the word meant leaves the first five for 12 of them, such as 日の and 中に. Without
looking for a verb or adjective that goes on in kana it was 262 and 21.

Names, with dictionary 33: of 7,638 sentences of Tatoeba that begin with a kanji 46 show a name and begin with it. 45 of
them found nothing before, and 項羽 only 項. In another 12,750 it was 80 of 81: the reader takes 明日雪 as a name in
明日雪が降る. It can also cut a name short, as 田中稔 in 田中稔子さんは. The person in full
replaces a letter in 2 of 67,911 that begin with two kanji or more, 三島由紀夫 and 項羽, both rightly. No query of the
sweep in Japanese shows a name, and of 8,505 texts in kana only ファト・フード, シリアン・コントロール and フスト・フード do.
Of 11,507 beginnings and wrong endings of common words in kanji 6 show one that is not meant: 追込って, and five for
跨がる such as 跨がた. Without the rule on what follows it was 402. With か, ら and ね among the endings 64 of 6,025
beginnings and wrong endings of words with two kanji or more showed a name, and 24 without them. Not cutting a name
in katakana takes 7 of 351 names from 4,056 sentences that begin in katakana: six were half a name, one was right,
ヒルトン in ヒルトンホテルに.

### Time

Only a text without an entry of its own takes longer, by the one lookup: on a busy desktop 5 to 100 ms, and up
to 190 for a whole sentence. Nothing was measured on a phone.

### Not mended

- **A sentence shows its first word alone.** 私は毎日日本語を勉強します gives 私.
- **A name alone,** as 田中, 織田信長 or 曹操: what is typed may be the beginning of a word, and the names have a
  mode of their own. So 曹操 alone shows 曹.
- **A name that the reader takes for a word:** たなかさんは shows 棚, ジョンは 煎 and トムが 富む.
- **A word that the reader takes for a name:** 琴の in 琴の魅力, 月が丘 in 月が丘の上に昇る, 今成 in 今成田空港に and
  きくこ in きくことは大切だ.
- **か, ら and ね after a name,** as in 田中か: 山登か and 繰返ら are verbs being typed.
- **A few verbs of one kanji while they are typed:** 読も shows さとる and 休も きゅう, as も is a particle too. It is 97
  of 28,714 beginnings of common verbs, and never the finished form.
- **Names before the larger file with them is there:** without it the page stays empty as before.
- **A list number before the text,** as in "1. 猫が好き".
- **A particle that is also okurigana:** 手が shows only 手がかり, 手がける and the like, 花は only 花恥ずかしい and a
  proverb. Of 28,670 texts of a word of N5 to N3 and a particle 94 lose the word by it, among them 目が, 人が and 雨も.
- **The form of a verb or adjective that is still being typed:** 動か shows 動かす and 動かない shows 動く, but 動かな
  in between shows 動 with the line, as no entry begins like that. So it is with 行かなか and 高かっ, and 分から has 分
  before 分からず屋. Of 1,379 such beginnings of forms 547 do not have the word meant within five. For 542 of them
  nothing was found before. Taking only what may come behind a word in kana would leave 201 of them, but lose
  書いてしまった, 買ってきた and 食べてみたい.
- **Kana with longer entries:** ゆびが and バスの show only what begins like that.
- **Spaces within a word.** 食 べ る shows 食.
- **いってみたい** and the like in kana, as みたい is none of what may come behind a word there.

### Tried and rejected

- **The first word wherever only longer entries are found.** While a word is typed they are what is looked for: of
  the beginnings of words in a sample 88 would have begun with another word, such as 待 before 待ち暮らす.
- **The first word of any text in kana that finds nothing.** Most are misspelled words, and the cut is then
  wrong: せんせえ would show 千. Of some 330 slips in words of N5 to N3 322 began with a wrong word, with the rule 26.

## Romaji as learners write it (2027-01-01)

Romaji was compared with the spelling that the dictionary has for a reading, so "okii", "gakko", "shimbun" and
"onna no ko" found nothing or an English word that contains them, and forms such as "nonde" only what is like them
in English.

`searchLooseRomaji()` in `db/search.ts` reads the text again in other ways, and dictionary forms are looked up for it:

- **Without its spaces,** with the particles "wa", "o" and "e" as they are written: "ki o tsukete" きをつけて.
- **With long vowels,** up to two of them: "okii" おおきい, "kyodai" きょうだい. That is enough for 1,689 of the 1,694
  words of N5 to N3 that have any.
- **With n for m** before b, m and p, and with ん before y and vowels: "shimbun" しんぶん, "honya" ほんや,
  "renai" れんあい. Of several n each is tried by itself too, as in "nihonichi" にほんいち, whose first is a に. That
  finds 15 more of the common words with ん before a vowel, written in 290 ways, and changes no other query that it
  touches: 56 English words, 23 phrases, 17 beginnings and 242 forms.
- **"sho" at the end of a form** as しょう: "ikimasho" 行く.

What works stays as it is, by these rules:

- If a common word has the text as its reading, or as a whole English meaning, it is not read in another way:
  "koko" is ここ and not 高校, "soda" is no そうだ. Nor are several words that a meaning begins with: "how are you".
- Several words are read as one only from 7 letters on. Shorter ones are mostly the beginning of an English
  phrase: "a bite" is not 浴びる, and "do you" not 同様.
- A text with l, q, x or a c that is not in "ch" is no romaji. wanakana would make a small ぁ of the "la" in
  "lai", and that 愛.
- Another spelling finds common words alone. A rare one is found only if nothing but the spaces differ, and
  only if no English meaning contains the text: "a kimono" is not 秋物.
- A loanword found by another spelling comes behind a word that is read just as typed, and behind a common verb or
  adjective in the form that is typed: "shimizu" is 清水 before シミーズ, "katta" 買う before カッター. A rare verb
  does not count: "esse" is エッセイ before 謁す.
- An English word comes first, however rare it is.

### Results

The sweep over 4,448 queries, the word first and within the first five, in percent. Both dictionaries, 23 and 33,
give the same:

| Romaji                    | Before     | After      |
| ------------------------- | ---------- | ---------- |
| As the dictionary has it  | 96.7, 96.7 | 98.3, 98.3 |
| As learners also write it | 49.0, 55.1 | 93.9, 95.9 |
| Inflected                 | 85.2, 88.9 | 88.9, 92.6 |

26 queries find their word, or find it earlier, none loses a place, and no query of another kind changes. 24 of them
now have it first, which 20 did not find before: 女の子, 病院, もしもし, 気を付けて.

Four lists are made from the dictionary, here 33: words of N5 to N3 with a long vowel or with ん before a vowel
or y, common loanwords, all written without the long vowels and the apostrophe, and forms of verbs and adjectives.
The word is first, and within the first five, for so many of them:

| List            | Queries | First, before | First, after | Five, before | Five, after |
| --------------- | ------- | ------------- | ------------ | ------------ | ----------- |
| Long vowels     | 1,716   | 296           | 1,233        | 518          | 1,429       |
| ん before those | 92      | 0             | 70           | 0            | 79          |
| Loanwords       | 2,152   | 607           | 1,745        | 689          | 1,936       |
| Forms           | 5,114   | 4,422         | 4,478        | 4,975        | 5,077       |

Three more lists show what else moves, with dictionary 33. The first word changes for

- 225 of 12,726 English words in the meanings that can be read as kana. Most are Japanese words written without
  their long vowels, as they stand in the meanings: "sangyo" was 産近甲龍 and is 産業.
- 62 of 2,618 beginnings of romaji words: "kankyo" was 官許 and is 環境.
- 1 of 3,817 English phrases: "or image", now 折り曲げる.

### Time

On a desktop, per query of the sweep, median and 95th percentile in ms. The differences are within what two runs
differ by. Nothing was measured on a phone.

| Queries | 23 before  | 23 after   | 33 before  | 33 after   |
| ------- | ---------- | ---------- | ---------- | ---------- |
| All     | 14.7, 74.6 | 12.6, 63.9 | 14.3, 75.0 | 12.7, 62.7 |
| Romaji  | 1.9, 16.0  | 1.8, 13.8  | 2.0, 14.3  | 2.1, 17.3  |

For 1,134 queries of the four lists the median is 1.0 ms before and after, and the 95th percentile 5 ms.

"ki o tsukete" takes 0.1 s, before as now, nearly all of it in the English search.

### Accepted losses

- **A rare word behind a common one** that is read with a long vowel: "roka" is 廊下 before 濾過, "sansho" 参照 before
  山椒, "yusen" 優先 before 湯煎, "zeni" 善意 before 銭. The rare one stays on the page. So do 死に and 死ぬ,
  which come behind 真意 for "shini".
- **A loanword behind a common verb:** "deta" is 出る before データ, "nizu" 似る before ニーズ.
- **A name that is also a form of a verb:** "matsushita" begins with 待つ, where companies of that name stood, and
  "nagase" with 流す.
- **The beginning of a word,** if it is a word or a form itself: "monda" is 揉む until the i of "mondai" is typed.
- **A few English words** that no meaning is as a whole: "fume" begins with 踏む, "aero" with 会う.

### Not mended

- "watashi wa" and "suki desu" find no わたし and no すき: what follows a word is cut off only in Japanese.
- "chotto matte" has no entry of its own.
- "matte" has 待つ only after twenty words that have "matte" in a meaning.
- "domo" begins with ども, which is common, so どうも is not looked for.
- "moshi-moshi" with a hyphen, and "tabete kudasai", a form with a word behind it.
- "okasan" has お母さん third, and "ikitai" 行く second.

### Tried and rejected

- **"ei" for a long e,** as in "sense" for 先生: that is an English word, and the i is heard and seldom left out.
- **Another spelling for what is a common word already:** it would put 高校 on the page for "koko", ここ.
- **Rare words by another spelling:** a short text has several, such as 校旗 for "koki".
- **Joining several words whatever their length:** 33 of the 3,817 English phrases would begin with another word.
- **A rare word that is read as typed, behind what the text means in English:** "soda" begins with 粗朶, brushwood, and
  サイダー comes later. Only the 2,022 texts that are both a reading and a whole English meaning can change, and
  dictionaries 23 and 33 give the same.
  - Behind a **common** word: 3 change, "bake" to 焼く, "waken" to 起こす and "gee" to もう. All three are better, but "soda"
    is not among them, as no word that means it is marked common. Too few for a rule of their own.
  - Behind **any** word: 125 change. 24 are English words that get better, such as "soda", "moose", "mute" and "yoyo". 20
    are Japanese words as English writes them, "shumai" 焼売 and "gobo" 牛蒡, some of them in place of another word that is
    read just so: today "jujutsu" gives 呪術 and "kukai" 句会. 33 are abbreviations, and
    there the word typed in romaji is no longer first: "uni" is ユーザー網インタフェース before 海胆, "ema" 企業経営協会
    before 絵馬. The other 48 are mostly as good as before or worse: "susu" is a dolphin before 煤, "nu" the Greek
    letter before ぬ.

## A note and "to get" do not hide the word (2027-01-01)

公園 means "(public) park" and 牛乳 "(cow's) milk". The note made that a meaning which only holds the word, so "park"
began with パーク and had 公園 in the 17th place. And 怒る, "to get angry", was 16th for "angry", behind 怒号.

`withNearMeanings()` in `db/search.ts` looks at the first sense of each word:

- **A note at the beginning** does not count: "(public) park" is as good as "park". Not so if it changes the
  meaning, as in "(not) anything" and "(a) little", nor for an adverb with と, whose note says what it goes with:
  ずるずる is "(dragging a large or heavy item) slowly".
- **"to get", "to become", "to grow" or "to feel" something,** if it is the very first meaning and nothing follows:
  the best such word comes first. "to get on" and the like are not this.

No harder word takes the first place from an easier one. Further down it may pass one, as 応用 for "application". By the
JLPT level a word with a note may pass the first one if it is as easy, and a verb for becoming only if it is easier. A
word without a level counts as the hardest. One with a note that is harder stands right behind the first, and one
without a level stays where it was.

### Results

With `yarn sweep:search`, in %. All other kinds of queries stay as they were:

| Queries                |    n | 23 before  | 23 after    | 33 before  | 33 after    |
| ---------------------- | ---: | ---------- | ----------- | ---------- | ----------- |
| Nouns                  |   93 | 83.9, 95.7 | 84.9, 96.8  | 90.3, 95.7 | 91.4, 96.8  |
| Adjectives             |   56 | 76.8, 89.3 | 80.4, 91.1  | 78.6, 91.1 | 82.1, 92.9  |
| N5, one word           |  490 | 99.4, 99.6 | 99.8, 100.0 | 99.4, 99.6 | 99.8, 100.0 |
| N4, one word           |  513 | 94.5, 97.5 | 95.7, 98.6  | 96.5, 97.5 | 97.9, 98.6  |
| N3, one word           | 2057 | 93.0, 97.9 | 94.0, 98.9  | 91.6, 97.1 | 92.5, 98.1  |
| N3, two or three words | 1015 | 97.2, 99.3 | 97.9, 99.7  | 96.7, 99.3 | 97.3, 99.7  |

Of all 5,090 queries the right word comes first for 37 more and 1 fewer with dictionary 33, and for 41 more and 3
fewer with 23. It is within the first five for 34 and 36 more, and for none fewer. None of the 1,240 forms of verbs
and nouns moves into the first five or out of them.

The first word also changes for 173 of the 1,623 English words and phrases that stand in the dictionary with such a
note or after such a verb (184 of 1,698 with 23). Mostly for the better: "milk" 牛乳, "rice" 米, "ring" 指輪, "soup"
スープ, "nurse" 看護婦, "washer" 洗濯機, "outlet" コンセント, "cardboard" 段ボール, "wet" 濡れる, "cloudy" 曇る.

That no harder word passes costs 2 of the 39 that the note alone would bring, "through" 中 and "tens" 何十, with
dictionary 23 also "a year" 年間. It saves "looks" 顔立ち, "sight" 照準 and "remains" 亡骸.

The time of a search is 13.2 ms before and 13.6 after, in the middle of the 564 English queries of the sweep, with
dictionary 33 on a busy machine.

### Accepted losses

- **"tired"** has 疲れる first and no longer しんどい, and with dictionary 23 "dry" 乾く and no longer 干る. Both are
  the better answer, and count as lost only because the other is of N3. "whereabouts" begins with 行方 there and
  not with 居場所. Also only there "schedule" has ダイヤ before 日程, "positive" 陽 before 積極的, "division" 師団 before
  分け, "territory" 領内 before 領域 and "merits" 優劣 before 良さ.
- **"better"** has 治る, "to get better", and no longer 増し, which is of N1.
- **A word of the same level with a narrower meaning** can pass the plain one: "detective" 刑事 before 探偵, "abuse" 悪口
  before 虐待, "emergency" 万一 before 非常, "temperature" 気温 before 温度, "hanging" 縛り首, "sex" 性別. With dictionary 23 also
  "front" 戦線, "mine" 機雷, "industry" 工業 and "pharmacy" 薬学. Each has the plain one further down.
- **Phrases that only begin a meaning:** "who are" and "which is" give たる, "(those) who are".
- **"yakuza"** loses 任侠, 極道 and これ者 from the end of the page, as what scores far below the first is left out.

### Not mended

- **"little"** begins with リトル as before.
- **Plurals:** "park" begins with 公園 and "parks" with パーク, as the meaning is compared with what was typed.
- **"at all" and "whatsoever"** show 何も, "(nothing) at all", and 何ら, "(none) whatsoever".

### Tried and rejected

- **A word of the same level stays behind one that has just that meaning:** it keeps 探偵, 虐待 and 非常, but also
  "secretary" 長官 and not 秘書, "manual" 手動, "ruler" 物差し, "knight" ナイト, "mask" 仮面 and "feed" 飼う, and
  brings 2 fewer first places with dictionary 33 and 3 with 23.
- **No word passes one that is harder than any with just that meaning,** and not only than the first: it loses
  "secretary" 秘書, "weight" 体重, "candy" 飴, "canal" 運河 and "power" 権力.
- **No note with an article counts:** it loses "only child" 一人っ子 and "step" 一歩.
- **"to get" for a word of the same level as well:** it brings nothing more.
- **An easy word whose first meaning ends with the word,** as "railway station" for "station", before those that are
  three levels harder: 1 more first place with dictionary 33 and 13 other first words, among them "meat" 鶏肉,
  "million" 億 and "hall" 会場. With two levels it is 3 more and 9 fewer.

## Names: whole ones come first in letters (2027-01-01)

The search for names (`db/name-search.ts`) is apart from the one for words. In kana and kanji it already put
whole names first, by how many people have them. In letters, "tokyo" was read ときょ, so 東京 (とうきょう)
was only found by its translation, among all others with that word, and on the web the first was TEPCO.
"sato" gave 里 and not 佐藤, and "London" gave ロンドーニョ, Londono.

- **A short vowel also stands for a long one,** as most people leave it out: "o" for おう, "u" for うう,
  and at the beginning of a name "o" for おお, as in 太田 "ota". These count as whole names, and the one that
  more people have comes first.
- **A translation that is the text counts as whole,** also if it is one of several ("Kōbe; Kobe") or has
  a remark behind it ("Sapporo (city)"). It comes after the whole names in kana, and before those that only begin
  with the text.

### Results

The share of queries with the right name in the first place, on phones. On the web it is the same after
the change. Before, it was 82.6% for the names in English, and within 1.3 points of the others.

| Queries                                                         | Number | Before | After |
| --------------------------------------------------------------- | ------ | ------ | ----- |
| The 1,000 commonest names of people, in letters, vowels short   | 783    | 88.3%  | 99.1% |
| The same with long vowels written out, "satou"                  | 787    | 99.2%  | 99.1% |
| The same in kana                                                | 788    | 100%   | 100%  |
| The same in kanji                                               | 975    | 100%   | 100%  |
| Prefectures, cities and sights, in letters as on signs, "osaka" | 76     | 60.5%  | 65.8% |
| The same in kanji                                               | 76     | 100%   | 100%  |
| Foreign places, people and firms in English, "London"           | 69     | 65.2%  | 91.3% |
| Every 1,493rd name, in letters                                  | 427    | 97.7%  | 97.4% |
| The same as its translation is written, "Kōha"                  | 493    | 98.2%  | 99.2% |

Where several names fit a query, the commonest counts as right for people, and for places the one that is meant.
The lists for all queries in kana and kanji are exactly the same as before. No list lost a name that it still has
room for. The time is the same for most queries, in Node 0.2 ms. One or two letters that are no
kana take longer, as so many names have them: "s" 94 to 115 ms.

### Accepted losses

A name whose vowel really is short comes after one with a long vowel that more people have: "ohara" gives 大原
before 小原, "yuki" 結城 before 由貴, "toyama" 遠山 before 外山, and "yokichi" 洋吉 before 与吉. Most are in the second
place then, and some further down: "kotaro" has 小太郎 in the sixth, "ichiro" 一路 in the fourth. Of the commonest
names for 5,000 readings, 29 lost the first place with short vowels and 32 written in full, and none left the list,
while the first place went from 89.9% to 97.5% with short vowels and from 99.1% to 98.5% in full.

### Not mended

- **Places among names of people.** The counts are of people, so "osaka" gives 大坂 first and 大阪 in the seventh
  place, and "nagoya" gives 名越 before 名古屋. The data does not say how well known a place is.
- **Names in kana before English ones:** "Canada" gives 金田, "Cuba" 久場, as the letters are romaji too.
- **おお before another お:** "ooka" gives 大岡 (おおおか) only since 2027-01-02, behind what is read おおか. "ouchi" gives 大内.
- **A translation that begins with "Ō",** typed with its macron: SQLite takes "ō" and "Ō" for two letters, so "Ōishi"
  does not count as whole. "oishi" gives 大石.

### Tried and rejected

- **"o" for おお anywhere in a name:** no more of the common names come first (99.1%), and "hiroka" gives 広岡,
  which is written Hirooka. Behind 広香 it is found since 2027-01-02: see [the last section](#names-as-on-signs-and-in-passports-2027-01-02).

## A place that is also a surname is among both (2027-01-02)

The data has one `category` for a name, and "person" goes first: of its 227,309 places 17,086 are also
surnames or given names, and were only found under "People". Under "Places", "tokyo" gave 東京医大, and of 76 prefectures,
cities and sights only six were found in letters. Now "Places" takes every name that is one. "People" and "All" are as they were,
and "All" still has one row for such a name, with both kinds on it.

Under "Places", for those 76:

| Queries    | First, before | First, after | Found, before | Found, after |
| ---------- | ------------- | ------------ | ------------- | ------------ |
| In letters | 6             | 61           | 6             | 76           |
| In kana    | 6 of 75       | 61 of 75     | 7 of 75       | 75 of 75     |
| In kanji   | 21            | 76           | 21            | 76           |

Under "People" and "All", each list is the same as before for these and for the 1,000 commonest names of people, in
letters, kana and kanji. Under "Places" the rows that were there keep their order, and the time is the same.

**Mended by the next section:** the counts are of people, so under "Places" too a place whose name more people have
came first. "osaka" gave 大坂 and 逢坂 before 大阪, which was fifth, and "sakai" gave 酒井 before 堺.

**Tried and rejected:** under "Places", names whose English text is exactly what was typed first. None of the 76 becomes
the first, and 大阪 falls from the fifth place to the ninth, as the data writes it "Ōsaka" and 大坂 "Osaka". 堺, 酒井 and
坂井 are all "Sakai".

### Known places come first under "Places"

The data does not count places, but it has the names of prefectures, cities, wards and stations. So of the places that are
the whole text, one with 県 or 府 comes first, then one with 市, with 区 and with 駅 (`knownFirst()` in
`db/name-search.ts`). That name has to have the same reading and no more than えき, く, し, ふ or けん behind it: 河辺駅 is かべえき and says
nothing of 河辺, こうべ, and 五日市, いつかいち, is not the city of 五日, which has that reading too. Only for letters and
hiragana, and only under "Places". Katakana stays as it was, as somebody who types カナダ means Canada and not 金田.

It was made with the first set below, and the others only checked it. First place, before and after:

| Places                                        | Number | Letters, before | after | Kana, before | after |
| --------------------------------------------- | ------ | --------------- | ----- | ------------ | ----- |
| The prefectures, cities and sights from above | 76     | 61              | 75    | 61           | 75    |
| Capitals of prefectures                       | 45     | 34              | 45    | 34           | 45    |
| Busy stations                                 | 54     | 45              | 49    | 48           | 52    |
| Other cities                                  | 50     | 44              | 49    | 44           | 49    |

宮崎, 仙台 and 池袋 stay the first. One place of all these loses it: 恵比寿 comes after 恵比須, as the data has 恵比須区. 琵琶湖
is still after びわ湖. Those that were not found as they are written on signs, such as 新橋 "shimbashi", are found since the next section. 武蔵小杉 is only there as 武蔵小杉駅, and 二子玉川 is read ふたごたまがわ in the data.

It is one more query, of at most 150 names by the index on kanji. The slowest searches take as long as before in Node: "s"
81 ms, "k" 78 ms, "か" 17 ms.

**Accepted:** some that are known for something else come after a city or a station: 立山 after 館山, 白川 after 白河, 馬籠
after 馬込, 若狭 after 若桜, 常陸 after 日立, 阿波 after 安和, 葛西 after 加西, 高尾 after 高雄, and 茨木 after 茨城. 神田 comes after 苅田, as the
data has no 神田駅. All of them are second, but for 河原町, which is third.

**Tried and rejected**

- **The number of places that begin with the same kanji:** 69 of the 76 in letters, 40 of 45 capitals and 44 of 54 stations. 千代 and 川内 came before
  仙台, and 袋 before 池袋, as a short name begins many that have nothing to do with it. Leaving the first place alone unless the other
  has 1.5, two or three times as many did not bring them back.
- **The number of the five kinds,** without their order: 72 of the 76, as 茨木 has a city and a station, and 茨城 only the prefecture.

## Names as on signs and in passports (2027-01-02)

Japan writes its stations, and people their own names, without the apostrophe and with m for ん before b, m and p. The search for
names read only what was typed: "shimbashi" and "homma" gave nothing, and "junichi" began with 純一郎. The search for words has read ん
both ways before, and `withSyllabicN()` in `lib/syllabic-n.ts` is now the one rule of both. The search for names also takes
"tch" for っち, and お for おお anywhere in a name: 東大阪 is "higashiosaka", and 中央 "chuo".

**What is read as typed stays before all of that,** with its long vowels as above, and so does an English name: "shinosaka" gives 篠坂 and then
新大阪, also under "Places", and "hiroka" 広香 and then 広岡. So no name lost the first place to one of these in 21,681 searches with 7,227 texts under "All", "People" and "Places", but for
奥武蔵自然遊歩道, which the data has twice and which has changed places with itself.

How many are found, before and after, with letters as on signs, and how many are the first after:

| Names                                       | Number | Found before | Found after | First after |
| ------------------------------------------- | ------ | ------------ | ----------- | ----------- |
| Common names of people, ん before b, m or p | 26     | 4%           | 100%        | 100%        |
| The same, ん before a vowel or y            | 22     | 0%           | 100%        | 95%         |
| Places with a station, ん before b, m or p  | 110    | 1%           | 100%        | 100%        |
| The same, ん before a vowel or y            | 45     | 2%           | 98%         | 91%         |
| The same, おお inside the name              | 102    | 4%           | 100%        | 78%         |

It is one more query for letters, 0.1 to 0.2 ms in Node, and only where there is another reading: a single sign, such as "ka", which reads the most names, takes as long as before. The search for words gives the same for all 5,090 queries of `yarn sweep:search`.

- **Accepted:** whole names push the last of those that only begin with the text out of the thirty: in 96 of the 21,681 searches.
- **Not found:** texts of more than 30 letters, a few long names that would have hundreds of spellings, more of them since う is also tried before お for 中央, and "zu" for づ, 新飯塚 "shiniizuka".
- **Tried and rejected:** おお anywhere on the same level as what is typed. Nine whole names lost the first place under "All", such as
  瀬野 "seno" to 妹尾. The known places before what is read as typed, under "Places": 美濃 "mino" came after 箕面.
