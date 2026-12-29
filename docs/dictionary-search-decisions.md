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

The built dictionaries are not in the repository, so CI skips `scripts/search.test.ts`. Run it
locally. It covers both paths: with full-text search, as on phones, and without, as on the web.

## Equal matches are ordered by JLPT level (2026-12-29)

`entries.priority` looked like frequency and is only length: 80 for a common word of one
character, 65 for two, 60 for three. Common words of the same length all tied and came in the
order of their JMdict number, so は gave 羽, on its side spelling は, before 歯 and the
particle, and the first card of "go" was the board game, not 行く.

Every one of the 22,575 common words has an `entries.jlpt_level`: from a frequency list for
15,355 of them, from the JLPT vocabulary lists for 6,699, and by hand for 521 (see
`source` in `data/jlpt-words.csv`). That is the nearest thing to a frequency that the dictionary has.

`frequencyOf()` is the one place that turns it into SQL: a level is worth 10, the length 0 to 7
within it, and words that are not common stay below all of these. Kana, kanji, romaji, conjugated forms and every tier
of the English search use it. It is in the SQL because each of those queries has a `LIMIT`:
one kana begins thousands of words, and an order applied afterwards cannot bring back what was
cut off.

How well a word matches still decides first: all of this is worth less than the step between a
better kind of match and a worse one. Only among conjugated forms does it mix with the rest: a
level is worth 10 there, and each step of the conjugation costs 5.

Without the column, as in dictionaries from before version 12, the length decides as it did,
only that romaji no longer looks at the number of meanings. The app replaces those, and the reader's lookup cannot read them either.

### Whole matches need more than the level

`weighSpellings()` corrects the level for words that are spelled exactly as typed. All of its
rules are general; there is no list of words.

| Rule                                                                          | Example                    |
| ----------------------------------------------------------------------------- | -------------------------- |
| Typed in kana, a particle, copula or auxiliary without kanji is above level 5 | と before 戸, は before 歯 |
| Typed in kana, a word usually written in kana gains one level                 | どの is 何の before 殿     |
| Typed in kanji, such a word loses one level                                   | 彼 is かれ, not あれ       |
| Typed in kanji, a mere suffix, prefix or counter has no level                 | 力 is ちから, not りょく   |
| A side spelling of a word has no level                                        | いえ is 家, not いいえ     |
| Typed in kana, between equals, the word with more meanings                    | いる is 居る before 要る   |

The particles need their own rule because the list has some of them as rare: と is level 1.
The fifth is there because a level describes the word as it is usually written. Without it
the new order put 机 first for 案 and 息子 first for 息.

### Results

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

The web has no full-text search and finds the English words another way. The Japanese part
is the same code: 11,814 queries in kana and kanji give exactly the same lists on both. Of
14,278 in letters, 99.0% have the same first word, and the figures above hold on the web within
0.1, except for conjugated romaji (71.2 instead of 73.0). In 130 of the 139 others the two do not
find the same words: the web finds text inside a word too, and stems differently. 134 of them
differed before this order as well.

The small dictionary has the same columns and gains as much (kana 81.2 to 88.4, romaji 82.2 to
87.1, English picked by hand 62.9 to 86.1). A search takes up to 0.4 ms longer with full-text search, where it takes 0.4 to
9 ms on a desktop; without it, 140 to 470 ms, there is no difference beyond the noise of 2%.

### Search inside a list

The JLPT lists are split by the same level, so the limit of an English step would leave out the
low ones as a block: "of" found 6 words of N1 instead of 690. Where a limit cuts something off,
`matchByFrequency()` therefore asks a second time for the words of the list alone. Now all of
them are found, 1,600 for "of". For the broadest queries in a list of 10,575 words that takes up
to twice as long as before (0.15 to 0.3 s on a desktop for "a"). The glosses are read with one
query for each word, up to 12,800 instead of 5,000, which may cost more on a phone.

### Accepted losses

- **Lost with the levels of version 27.** 故郷 gives こきょう before ふるさと, 主 ぬし before
  おも, むね 棟 before 胸, "an" 餡 before 案, しょうちゅう 掌中 before 焼酎, しんじょう 身上 before
  信条. カツ gives 勝つ before the cutlet and セント 遷都 before the cent: the search
  makes no difference between hiragana and katakana, and both words fell a level or more.
- **The rarer of two words has the better level.** なく 鳴く before 泣く, たより 頼り before 便り,
  ひなん 避難 before 非難, ゆうかん 夕刊 before 勇敢, してき 私的 before 指摘, おろか 疎か before
  愚か, しょく 食 before 職, かる 駆る before 刈る, しん 心 before 新, へい 兵 before 塀,
  ぶたい 部隊 before 舞台, さつ 札 before 冊, もと 下 before 元.
- **A kana word that is not the likeliest.** かね the particle before 金, おっと "uh-oh" before 夫,
  ああ "like that" before 嗚呼; "ooku" gives オーク before 多く, "chuu" 宙 before 中.
- **Equals.** The number of meanings settles けん 剣 before 件, しょうたい 正体 before 招待, もえる
  萌える before 燃える, なおる 直る before 治る, いらい 依頼 before 以来, じはん 自販 before 時半,
  じゅうだい １０代 before 重大, いっかい 一階 before 一回. In kanji nothing does: 抱く gives だく before
  いだく, １日 ついたち before いちにち.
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
- **Conjugated forms.** いたします gives 居る before 致す, しまって 閉まる before 仕舞う, しめした
  締める before 示す, すみました 住む before 済む, 触れて 触る before
  触れる, 立てている 立つ before 立てる, とおそう 遠い before 通す, あわせよう 会う before 合わせる,
  なした 為す before 成す. The cost of a conjugation step is small next to a level.
- **While typing**, some words leave the first five for commoner ones: "kot" こと (3rd to 12th),
  "tok" とき (2nd to 14th), ちゅ ちゅう (2nd to 11th), "tsuk" つき (2nd to 7th). 221 words enter
  the first five after two kana and 46 leave; after four letters 284 and 51.

### Two tests expected the old order

- **"money"** gives お金 (level 5) before 金 (level 3). The new order is right: お金 is the
  everyday word, and 金 alone can be read きん, "gold".
- **"text"** gives テキスト, whose whole meaning is "text". It gave 条文 and 本文, "text (of a
  law)" and "text (of a book)", only because their spellings are shorter.

### Tried and rejected

- **The level alone:** kana 95.9, romaji 95.0, kanji 98.5, but と gave 戸 and 彼 gave あれ,
  and by use kana reached only 76.8 and kanji fell to 92.2.
- **Another gain for words usually written in kana.** Without it kana is 97.1 (98.0 by use), with
  one level 97.1 (98.3), with two 96.9, with three 96.8 and with five 96.6.
- **The number of meanings in place of the length, or on top of the level.** The search for
  romaji had it as up to 20 points, which outweighs a level. In place of the length kana falls to
  96.9: もっとも gives 尤も and もり 守り. Between equals alone it costs a few queries (97.1 to 97.0,
  romaji 96.1 to 95.8) and wins the ones that matter: いる, とる, ひ, こ and かんたん, so 98.3 to
  98.7 by use. Typed in kanji it only trades: it mends 入る and 得る and breaks 金 and 風.
