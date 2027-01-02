# Reader lookup and furigana — decisions

Every entry here is a question that has already been argued out with numbers.
Re-opening one is fine, but bring a new measurement, not a new opinion.

## How to measure a change here

Both the tap pipeline and the furigana pipeline are deterministic given the
built dictionaries, so any change to them can be measured exhaustively instead
of argued about.

- **Taps.** Resolve `smartLookupWithOffset` at every character of
  `test/corpus/bocchan.txt` before and after, and diff the matched span and top
  entry. The reader sends 15 characters before the tap and 20 from it
  (`reader-webview/src/index.ts`). The gate below takes 24 either side, as did
  sweeps recorded here before JTN-186. **37,411 taps** — the whole file. The
  "~11,250" this line used to say is the first 12,000 characters, and a sweep
  stopped there was reported as the corpus for the whole of the 2026-10-09 lookup
  work; widening it to the file found a blocker on the first run. Resolve `autoLookupWithOffset` too when the change
  can touch names: auto mode is a different walk and the committed gate is
  word-mode only. `scripts/tap-consistency.ts` is the committed gate over the same corpus
  (`yarn check:tap-consistency`); it reports the share of taps that agree with
  every other tap landing inside their own span, currently **98.3%** (100
  disagreeing pairs).
- **Taps on modern sentences.** `yarn sweep:tatoeba` taps 2,000 sentences of
  Tatoeba, whose index names the word behind each piece, and counts how often the
  first entry is that word. Bocchan can only show what changed; this also shows
  which answer was right. The sentences are not in the repo; the script says where
  to get them.
- **Furigana.** Resolve `resolveFuriganaBatch` over every kanji-initial
  substring of the corpus, up to 8 characters. ~54,900 surfaces.
- **Counters.** The `counter_readings` table is finite: resolve all 2728
  distinct `combined_kanji` forms and diff. This bounds any counter change
  exactly.
- **Bookmark highlights.** Also run `yarn sweep:furigana --out <file>` before
  and after any change to `deinflect.ts`, because the furigana resolver reads
  the same candidates: the bookmark work of 2026-10-01 added nine kuru rules
  and changed 0 of 67,299 surfaces, which is how that was known rather than
  assumed. `yarn why:highlight --list <export.jiten> --text
<file> --json <out>` runs the shipping matcher and the shipping painter over
  a whole text and reports every painted span with its provenance, plus
  distinct surfaces, spans, boxes and the share of Japanese characters
  covered. `--diff` compares two runs. Measure on both
  `test/corpus/bocchan.txt` (1,926 surfaces against a real 8,586-entry list)
  and the local page fixture. The labelled cases are
  `test/fixtures/bookmark-highlight-cases.ts`, run by
  `packages/japanese-reader/src/bookmarks.cases.test.ts`; expectations the
  code does not meet yet are listed in each case's `knownRed` and run as
  `it.fails`, so the suite is green today and goes red the moment one is
  fixed.

**Most taps that the index of Tatoeba calls wrong are no fault** (JTN-285, 2026-12-31). In 1,199 random sentences and automatic mode 2,749 of 19,819
taps differ from it, 13.9 %. 420 were read one by one and nearly all others in groups: **584 are real faults, 2.9 %** (2.6 to 3.4). The rest cuts the
sentence elsewhere, 降伏しない for a tap in しない and 雨が降る for one on 雨. A blind second judge agreed on 235 of 250. So the right word is first in
about 97 of 100 taps there, and in about 91 of 100 in 450 taps of older books and children's stories.

| real fault                        | per 1,000 taps | such as                                           |
| --------------------------------- | -------------: | ------------------------------------------------- |
| letters of two words taken as one |           10.0 | なお\|それ 恐れ, した\|こと 凧. About 31 in books |
| another word in the same kana     |            4.9 | 家についた 吐く, 彼らのうち 家                    |
| a phrase that is not meant        |            2.8 | シャツについている に就いて, ６時には 時には      |
| な "don't" for the な of 有望な   |            2.4 | mended, JTN-287                                   |
| too short                         |            2.2 | いなくなった 無くなる, るつぼ 壺                  |
| もの "because" for 物             |            2.0 | mended, JTN-287                                   |
| a noun for the form of a verb     |            2.0 | いただき 頂, 息子があり 蟻                        |
| a name                            |            1.6 | その子 and 家の前, mended, JTN-293. 13 in books   |
| another reading of the kanji      |            1.2 | １日 ついたち, 運転が下手, mended, JTN-289        |
| a form that is not known          |            0.4 | 買わねば, mended, JTN-287                         |

Of the furigana 1,105 of 19,844 words with kanji differ from the index. 24 of 200 read are real faults, about 7 in 1,000 words: 方 かた for ほう, 頭がよい あたまがいい,
２軒 のき. By 2027-01-01 it is about 1.5 in 1,000, see "Counts that a rarer word takes" (JTN-294).

**Measure from a copy of the tree, not by reverting the one you are working
in.** `git archive <sha> | tar -x -C <dir>`, then symlink `node_modules`, the
two `assets/*.db` files, `packages/reader-webview/dist` and
`packages/reader-webview/bundle.ts` — the last two are generated and nothing
resolves without them. `yarn vitest` and `scripts/*.ts` key off `__dirname` and
work from there unchanged. **An ad-hoc sweep script with absolute imports does
not**: it will silently measure whatever tree those paths point at, which is
how a "before" run can report the "after" numbers. `git stash` is worse than
both — a second agent or a second terminal measuring at the same time gets
garbage, and the 2026-10-09 review found two reviewers doing exactly that.

**Bocchan is 1906 prose and cannot show everything.** Three of that day's
regressions were invisible in it: the ～なく rules misfiring on adj-i adverbials
(found by sweeping all 4,155 ～ない-adverbial dictionary surfaces), the name
override straddling word boundaries (found on 236,778 characters of modern
Wikipedia — 東京府と東京**市** answered the given name きょういち), and a
one-character drag (found by reading `touch.ts`). A synthetic population built
from the dictionary and a page of modern prose are both worth more than another
pass over the corpus.

**None of this runs in CI.** The dictionaries are build artifacts and the
workflow does not fetch them, so `test/dictionary-db.ts` makes every suite that
queries them `describe.skipIf` — three of the five files added for the lookup
work skip entirely there, and `yarn check:tap-consistency` is not a CI step at
all. The sweeps above and those suites are local gates. What CI does gate is
the pure rule table: `deinflect.*.test.ts` and the scoring helpers.

A change is shippable when the diff is enumerable and every entry in it is an
improvement, neutral, or a regression named and accepted in this document. A
regression nobody wrote down is not accepted, it is unnoticed.

**The gate is a tripwire, not the judge.** It counts taps that agree with each
other, and two taps agree perfectly well on a wrong answer — a junk span that
swallows its neighbours makes every tap inside it agree, so a regression can
_raise_ the number. That happened here: 倒してやった answered as してやった scored
better on the gate than answering やった, and a character cap chosen by the gate
alone picked the worse of two rules by four pairs. Read the corpus diff. The
gate's job is to catch what you did not look at.

## Taken

### Counter readings lose to a common word they contradict

`counter_readings` is a generated number × counter cross-product, so it holds a
reading for every spelling the product can make, including ones nobody writes.
It was consulted before the word lookup and returned unconditionally, so 一種
got いっくさ from 種/くさ "counter for varieties" while the tap lookup, which
never reads that table, said いっしゅ.

A counter now loses only when it contradicts a **common** entry for the **exact**
same spelling — no deinflection, same kanji form. A counter that agrees, or one
for a spelling the dictionary lacks, keeps its entry and its `isCounter` flag.

Measured: 16 of 2728 counter forms change, all to the reading the dictionary
already held. 3 of 54,897 corpus surfaces change. Commit `ddd43b1`.

### A counter's reading does not pay a word that only sounds like it

The tap matched `counter_readings` by kana as well as by kanji, and paid 420 to
any entry with that reading. 殿 is read との and so is 十幅, so once that row is
spelled correctly 彼との約束 answers 殿. The table's own mistakes hid it, and it
was already happening elsewhere: 散打 for 婆さんだ, 二胡 for 見る度にこいつは,
二兎 for いいのにと. In the published table 371 readings match only words that are
not the counted form, and 307 match the counted form itself.

Three rules now:

- **The entry has to hold the counted form in kanji.** ろくにん still finds 六人.
  A reading shared by several counters keeps them all, since the first row used
  to decide alone whether いっかい was 一回 or 一階.
- **A counted form is not cut out of the front of a longer count.** いっぽう is
  also 一包 and ごかい also 五回, so 一方 and 誤解 keep the tap; with the first
  rule alone they answered 一歩 and 五果. A longer word that is no count proves
  nothing: when any written word was enough, いっこください answered 一刻 and
  ひとりです answered 一人で.
- **A kana word spelled 何 + something gets 60.** なんぼ, なんの and なんて were
  found only because 何舗, 何幅 and 何手 are read that way. なん is common, and
  that outscores a longer word by 50. At 120 the rule starts to take でしょう out
  of きれいなんでしょう.

Measured with the published table and with one whose readings are corrected. The
two now give the same answer at every tap below but one: the bare word なんぽう is
南方 once 何包 is read that way, and 何歩 before.

| population                                | taps   | change |
| ----------------------------------------- | ------ | ------ |
| `test/corpus/bocchan.txt`, word mode      | 37,411 | 91     |
| the same, auto mode                       | 37,411 | 89     |
| two children's stories, about 70% kana    | 10,197 | 24     |
| every counted form in kanji               | 5,929  | 0      |
| every counter reading in kana, on its own | 9,179  | 431    |

The dictionary holds 345 pairs of a counted form and its reading; a tap on the
bare reading still finds the whole span for each. `check:tap-consistency`
**98.1% / 118 → 98.2% / 112**. The final sweep resolved the 1,493 corpus taps
with a table match or a なん word in reach; no other tap can differ, and none did
in a full run of the first rule.

**Accepted, by name:**

- には lost the luck of being 二波. Six corpus taps now read wrongly
  across it: のに in 碌なものにはならない (2), かに 蟹 in 小僧共なんかには, そこに 底荷 in
  そこにはいろいろな, そうに 僧尼 in 気の毒そうにはいって, しに in 何しにはいってる.
  Expect it more often in modern text, which writes more kana: うちに 打ち荷 in
  うちにはいない, ここに 個々に in ここにはなにもない. Kana-run junk, as under Open.
- 倒れそうなんだ and そうなんだ answer 遭難 where they answered 涙. Both are wrong;
  the old span was the better one. 学生なんだから answers 何だか, also wrong.
- A tap on な in それなんぼ answers それな, where it answered 何ぼ. ん and ぼ still
  find it.
- いってきた answers 一滴 where it answered 一手. Both are wrong; it is 行ってきた.
- 44 readings tapped as a bare kana word stop short, because the word they spell
  is not a count and is not common: ろくじ 六時, はちじ 八時, ごび 語尾,
  きゅうご 救護, ななし 名無し. 六時 and 八時 come back once the table has a row
  for 時, which it lacks.
- **A drag over several words at the very start of the text** can lose the bonus
  on its first word, because a drag only looks up counter readings from the first
  character it is sent, ten before the selection. With nothing in front,
  きゅうかくをみる answered 嗅覚 and then 球界: 35 of 1,356 such selections, and
  none of 13,677 taken from running text. A drag over exactly one word of
  two characters or more always gets that word first; only the order of
  homophones can differ, ごう 号 before 合. The cause is fixed under "A drag
  does not inflect what never inflects".

Rejected on the way: no bonus for kana at all loses ろくにん, さんそく and
いちばんめ; paying every word marked "usually kana" loses 休暇, 散歩 and 五つ.

### One or two kana are not paid as a count

The 420 for a counted form went to its kana reading wherever the letters stood. にど
won in 寝る時にどんどん, にか in 釘にかけ, and くじ, once the table has a row for 九時,
would win in くじら and もくじ. A count of one or two kana now earns nothing. It is
still found as a word, on its own merits.

| population                                          | taps   | change |
| --------------------------------------------------- | ------ | ------ |
| `test/corpus/bocchan.txt`, word mode, auto mode     | 37,411 | 9      |
| two children's stories, about 70% kana              | 10,197 | 8      |
| every counted form in kanji, and its reading        | 15,108 | 34     |
| 20 counts behind 12 words with 15 endings, 29 verbs | 4,180  | 0      |
| drags over the stories, Bocchan and the counts      | 13,647 | 0      |

The 17 in running text are all better or level: 時に, 癖に, 常に and 今に are found
again. On 220 made-up kana sentences without a count, 1,534 taps, a wrong count
answered 61 and now 29. `check:tap-consistency` stays at 98.2%, 112 → 111.

**Accepted, by name:**

- にど, にじ, にぶ and やえ are lost behind another word, 14 taps on 112 common counts
  in kana behind 13 openings: 5,461 of 5,512 were found and now 5,447. ごど goes the same
  way, and so do ごじ, くじ and よじ once the table has 時. On their own the common ones
  are found.
- The 34 taps: 7 are on にか, ごか, ごや, ごど, にい and とえ as bare words, none of them
  common. The other 27 are inside longer counts such as にかげつ and ごかしょ, which
  answered にか 二価 or ごか 五果 and now に, ご or かげつ. Both are wrong.
- **Longer counts still win across other words**: さんかい in おかあさんかいもの,
  さんがい in おとうさん|がいない, ごがつ in りんごが|ついた, くがつ in ぼく|がつくった.

**Rejected: dropping a longer count that another word runs into.** Two versions were
tried. Both lost real counts, because everyday words turn up across a boundary by
chance. Of the 4,180 taps above, `master` finds the count in 4,013 with the published
table, and in 4,086 with one that has rows for 円, 月 and 時.

- Any common word, unless an easy word ends before the count: 3,845 and 3,846 were
  left. 辛い took いちまい from さむいからいちまい, and 未定 took いっかい from みていっかい.
  With the larger table it was also いちじかん in 駅からいちじかん and くがつ in
  たんじょうびはくがつです. That table's wrong counts were gone from the four sentences
  above, but がいない then answered 害 and ぼくが 墨画.
- Only an N5 noun or pronoun in its dictionary form, inside the count: 3,848 and 3,793
  were left. 今朝 took さんにん from 駅だけさんにん, and 弟, which can be read てい, took
  いっかい from 食べていっかい. It misses りんご, which is N2, and ぼく, N4, and with N4
  words 3,764 and 3,639 were left.

### Some counts are never matched from kana

The corrected counter table (jiten-data#3) reads 三階 さんがい and 一箱 ひとはこ, and has
rows for 月, 割, 文字 and 種. Everyday kana runs into those readings, because a particle
ends one word and the next one begins: さんがい in おとうさんがいない, さんがつ in
おとうさんがつくった, ろくがつ in きろくがつづく, ひともじ in このひともじぶんで, ひとはこ in
このひとはこない, さんわり in おばあさんわりと, and にしゅ in うちにしゅじんがいる. So the table
is not matched from kana for 月, 割, 文字, 三階, 一箱, 二種 and 三種. Written 三階, 一箱, 5月
or 3割 they use it as before, and so do furigana and the counter pages.

月, 割 and 文字 are left out as whole counters, since a list made from one set of sentences
missed さんがつ, ろくがつ and じゅうがつ. 種 is not, since only
these two of its readings failed.

Most of them are dictionary words and are found as that: ごがつにいく answers 五月 and
ひとはこください 一箱. The published table has none of these readings except にしゅ and さんしゅ,
as 二首, 二株, 三首 and 三株, which are no dictionary entries, so nothing changes for it. With the
corrected table, compared with today:

| taps                                                                  | rows alone | with this rule   |
| --------------------------------------------------------------------- | ---------- | ---------------- |
| 379 on everyday kana sentences, answers changed                       | 36         | 0                |
| 1,534 on made-up kana sentences without a count                       | 10         | 0                |
| 1,452 on two everyday words that join into a new reading              | 213        | 5                |
| 1,073 on a word after a particle or さん that a new reading runs into | 92         | 22               |
| 4,180 on counts behind other words, count found                       | 4,086      | 4,021, was 4,013 |
| 108 on these counts alone, behind きょうは and behind 駅から          | 89 found   | 72, as today     |

The 1,452 were made from N5 and N4 words and the 1,073 also from N3, for every reading that
is new or moved in the table. Bocchan and the two stories hold none of the readings left out.

**Accepted, by name:**

- Counts the rows alone would have found stay as they are today: きょうは|いちがつです answers
  狂悖, |いちわりです 一羽 and たんじょうびは|くがつです 美白.
- Hours and 二週間 are often written in kana, so they stay matched and take a few words:
  はちじ in わたしは|ちじです, しちじ in たかいし|ちじょう, ろくじ in き|ろくじかん, and にしゅうかん
  in ともだちに|しゅうかんをきく.
- さんきょく (三曲) takes たなかさん|きょくど, and この|ひとふくろ answers 一袋.
- さんがいにいる answers 三界 with 三階 second, with or without the rows.
- In digits the count wins over a longer word: 1円玉, 1円札, 5月病 and 5月雨 answer 1円 and
  5月 once the table has 円 and 月.

### Rejected: a longer word over a count in digits

1日中, 3年生 and 2人組 written with digits answer 1日, 3年 and 2人 on the number, where the
kanji spelling answers the whole word. So do 1円玉 and 5月病 with the corrected counter table.
Of the 4,993 dictionary spellings that begin with a number up to 99, 389 stop at a count or
another shorter word with that table. This is accepted. Another 314 begin with a two-digit
number and answered only digits, 20歳 as 20. That was a separate fault, and the next section
mends the part of it that people write.

Two attempts failed:

- **Letting the longer word win** broke 12月3日月曜日, 平成3年生まれ, もう1年生活した,
  1日中国にいた, 3本足りない and 1回生まれ変わる.
- **The same, unless a common word starts at its last kanji and runs past it.** That keeps
  all six. It fails where the last kanji is the whole next word: 1人|前に出た, 2人|前に座る,
  3日|熱が出た, 1日|目を閉じていた and 2日|間が空いた are right today and answered 1人前, 2人前,
  3日熱, 1日目 and 2日間. It also fails where the next word is not marked common, as in
  3人|称えた and 1歩|先立つ.

Taps on the number, right answers, with the corrected table and with the published one in
brackets:

| sentences                          | today   | second attempt | any word, not only a common one | only common longer words |
| ---------------------------------- | ------- | -------------- | ------------------------------- | ------------------------ |
| 49 with the longer word meant      | 5 (9)   | 49 (49)        | 47 (47)                         | 25 (29)                  |
| 59 with a next word that runs on   | 55 (49) | 53 (47)        | 55 (49)                         | 55 (49)                  |
| 20 with one kanji as the next word | 20 (20) | 2 (2)          | 10 (10)                         | 17 (17)                  |

Spelling cannot settle it: 3日熱が出た is a fever for three days or a three-day fever, and
what follows is the same. Asking also that no particle except の follows does not help
either: it keeps 19 of the 20 but finds only 27 of the 49 longer words, and loses
木が1本|道の脇に立っている and 3日|熱のため休んだ. The kanji
spelling has the same fault, 一人前に出た answers 一人前.

With the numbers of the Bocchan excerpt rewritten as digits, 80 of 1,104 taps changed with the
corrected table. In 22 a longer word replaced a count, 20 times 1人で for 1人, and two of those
are doubtful: 船頭は1人で says there was one boatman. In the other 58 the answer today is a
bare number or a piece after it, as in 1番 and 1応. Two of them went from 三 and 股 to 三股, a
forked stick, in 3股半, three and a half strides. The kanji spelling already answers so.

### A number of two digits is looked up as the dictionary spells it

20歳 answered 20, and 24時間 answered 2, 4 and 時間 (JTN-179). Digits were only looked up one
by one as kanji, 二〇歳, while the dictionary has 二十歳 and ２０歳. So for a number of exactly
two digits with something after it, the tap also looks up the full-width spelling, and scores it
as the spelling on the page. 20歳, 30分, 11時, 24時間, 10人, 20代 and 21世紀 now answer the whole
word on every character. 27日 answers にじゅうしちにち, no longer 二七日 ふたなぬか.

It is not looked up in four places, where the answers stay as they were:

- With nothing after the digits: ３９ and ６４ are entries, and 39人 must not answer サンキュー.
- At the end of a longer number: 2010年, 3.10人, 1,020円. A time does count, 10:30分.
- After 第: 第10代 is the tenth, not the teens.
- Where the span ends inside a common word: 10人気, 10分野, 25日本語, 12時間. Counters and suffixes are
  not words here, so 30分間 and 11時半 answer 30分 and 11時.

| taps                                                                    | changed |
| ----------------------------------------------------------------------- | ------- |
| Bocchan as printed, 37,411 (it has no such digits)                      | 0       |
| Bocchan with its numbers from 10 to 99 in digits, 339 around them       | 17      |
| Bocchan with single numerals and 十 in digits, 1,104                    | 5       |
| the 2,857 counter forms in kanji and both kinds of digits, 18,070       | 17      |
| first digit of the 314 dictionary spellings, 49 now answered whole      | 79      |
| second digit of a number before 1,153 common words such as 分野 or 時間 | 17      |

All 17 and 5 in Bocchan are right: 30分, 10分, 10人 and 10時. Both counter tables give the same
counts. The furigana of 12,797 surfaces does not change. Tap consistency is 98.1%, was 98.2%,
on the sentences of Bocchan with such a number, and 97.6%, was 97.4%, on 263 made-up phrases.

**Accepted, by name.** On the digits these answered the number before, 56 its single digits. All
are answered this way today in full-width digits:

- **A generation or an ordinal in 代** answers the age: 10代目, 20代目, 10代将軍, 10代続く老舗,
  10代にわたって, 20代当主 and 40代大統領. 代目 is a counter to the dictionary, like the 分間 of 30分間.
- **30分の1 and 10分の3** answer 30分 and 10分, minutes. 10分の1 is an entry and is whole.
- **An inflected verb after a bare number**: 10分かれた and 10分かった answer 10分, 10代わった 10代,
  10進んだ 10進, 10割った 10割, 16強まった 16強. 10人となり answers 10人.
- **A rare word after a bare number**, as only common ones are asked: 10万丈 answers 10万, and
  56すい臓 the slang 56す, ころす.
- **On the character after the number**, the word that starts there gives way to the count in 3 of
  1,392 taps on common words and their inflected forms: 10代った and 10代って answer 10代, as
  3代った answers 3代 today, and 16強く answers 16強, where 3強く keeps 強い. 10分かった, 10分かれた,
  10進んだ, 10割った and 10代わった keep the verb there. Of 8,080 on rare words, 1,017 give way:
  12月齢 answers 12月, 14日齢 14日 and 10万両 10万. In 699 of them a single digit does not keep the word
  either with the corrected table, in 528 with the published one.

Not mended, as before: 10人目, 10人前, 12月末, 10万人, 12日付 and 20世紀末 on the digits, because
人目, 人前, 月末, 万人, 日付 and 世紀末 are common words. 10年 and 10回 are not in the dictionary
in full-width digits, nor are 18歳, 15分 and 12人 at all. A drag over 20歳 still answers 20 and 歳.

**Rejected: reading the number as kanji numerals, 20歳 as 二十歳.** It answers all 314 spellings
whole. It also turns 18番 into おはこ, 20年 into はたとせ and 12分 into じゅうにぶん, "more than
enough", because the kanji spelling has other words that nobody writes in digits.

### A tap's entries rank by which one the spelling heads

JMdict lists an entry's spellings most-prevalent first, so a surface that is an
entry's headword spelling is better evidence than the same surface sitting in
someone else's variant list. 自ら heads みずから but is only a second spelling
of 自ずから/おのずから.

Measured: 282 of 11,256 taps change, 22 distinct, all improvements or lateral,
no span moves. Commit `3046072`.

### No JLPT term in tap entry ranking

`scoreEntryForMatchedSurface` used to pay `80 - jlptLevel * 10`, so between two
entries sharing a spelling the **harder** word won. A JLPT level says how hard a
word is to learn; it is not evidence about which word a sentence means. 止まらず
gave とどまる (N2) over とまる (N5).

The term is gone. What remains is commonness, headword spelling, exact surface
match and counter hints — all of them evidence about the text.

Measured: 895 of 11,256 taps change, 92 distinct. Wins include から 殻 → the
particle (96 taps), ある 或る → 有る (34), もっとも 尤も → 最も (24), のよう
載る → 乗る (21), なる 生る → 成る (16), なら 奈良 → the particle (14), とうとう
等々 → 到頭, 向う 向かう → 向こう, 居た おる → いる, ここ 個々 → 此処, なし 梨 →
無し, とまる 泊まる → 止まる, 解けた 溶ける → 解ける, そうじ 相似 → 掃除. Costs:
うち 内 → 家 (10 taps), 出来 でき → しゅったい (4), くらい 位 → 暗い (3), たくて
(3). の 野 → the particle is a win as well. は went from 刃 to 歯, both wrong, and has been
the particle since "A word in kana is first the one written so".
もっとも 最も was no win in Bocchan, which means 尤も nearly every time. Commit `d7b84f0`.

**Rejected alternative: inverting the term** so the easier word wins. It fixes
more — 1500 taps, 159 distinct, including everything above plus 時, なんて, かも
— but regresses the particle と to 戸 on **118 taps**, plus 時 とき → じ and 二十
→ はたち. Dropping the term outright keeps the wins without that.

(For a kanji with no other kanji beside it the level counts since JTN-190, but only between two words that
both own it: see "A lone kanji is the word it is the usual spelling of".)

### New JLPT levels move no tap and no reading, only what is shown

Dictionary version 27 changes the level of 303 words and 39 kanji. The level is in no score, so
the words, their order and the readings stay. It decides the badge on the tapped word and, for a
reader who shows furigana only from a level on, which words have it.

Measured with the old and the new levels in the same dictionary. Only text with a changed word
can differ, so the taps were picked near one, and 3,500 unfiltered taps showed that this misses
none. This was before "An inflected form is first the commoner verb", which asks the level where
two verbs are equal otherwise.

| Measured                                      |      n | Other word, order or reading | Other level |
| --------------------------------------------- | -----: | ---------------------------: | ----------: |
| Taps in Bocchan, near a changed word          |  3,500 |                            0 |          89 |
| Taps in 6,000 sentences of Tatoeba, likewise  |  2,500 |                            0 |          76 |
| Furigana surfaces, the whole of Bocchan       | 19,887 |                            0 |         681 |
| Furigana surfaces, 1,000 sentences of Tatoeba |  9,244 |                            0 |         272 |

Of the 3,568 readings that Bocchan shows for words of N3 and harder, 21 go and 26 come. For words
of N4 and harder it is 7 and 10 of 4,959, for N2 and harder 20 and 24 of 2,303, for kanji of N3 and
harder 22 and 15 of 1,445. Most follow the level: 癖に is N4 now, 分 (ふん) N5.

**Accepted:** some wrong readings are shown to more readers, as the rare word they come from is no
longer N5 or N4. They were chosen before too: it is an error of the resolver, and the wrong level
hid it.

- 入る い for はい, the one that matters. いる is N1 and was N5. 部屋に入った has い over 入 now
  also for a reader who shows words of N4 or N3 and harder: 7 of the 1,000 sentences of Tatoeba.
  In Bocchan most are right, as it writes 要る so. It is はい since the section named above.
- 出来 しゅったい for でき (5 in Bocchan) and でか in 出来そうもない (1), 下手 したて for へた (2 in Bocchan,
  1 in Tatoeba), 埋める うずめる for うめる (2), 縁 ふち for えん (1). All but 縁 are mended in the next sections.

### A word in kana is first the one written so

A tap on the particle は answered 歯 "tooth", に 荷 "load", こと 琴 "koto", で 出 and
いました 射る "to shoot" (JTN-186). All of these are common, spelled so and the first
reading of their entry, so they scored the same, and the lowest entry number won.

Where the surface is only kana, `scoreEntryForMatchedSurface` now adds 10 for a common
entry that has no kanji form, or whose first sense the dictionary marks as usually written
in kana (`uk`), and 5 where only a later sense is marked. Any other evidence is worth at
least 20, so this orders equal entries and nothing else. No span moves, in word mode or
auto mode, and a drag sorts by the same points. The search of the dictionary screen has a
ranking of its own and does not change.

| taps                                                     | first entry changes | right before | right now |
| -------------------------------------------------------- | ------------------- | ------------ | --------- |
| 33,700, `yarn sweep:tatoeba`                             | 2,600               | 24,982       | 27,268    |
| 33,925, the same with `--seed 186`                       | 2,679               | 25,375       | 27,607    |
| 33,484 on the 2,000 other sentences that found this      | 2,535               | 25,063       | 27,297    |
| 37,411 in Bocchan, word mode, with what the reader sends | 2,236               |              |           |
| the same in auto mode                                    | 2,172               |              |           |
| the same in word mode, 24 characters either side         | 2,236               |              |           |

The last row is worked out from the taps before the change and the rule. Half of it, 20,000 characters,
was also run, and every tap came out as worked out. So did every tap of the three rows above it.

In the three samples 6,803 taps became right and 51 wrong; 951 were wrong and stay so, and 9
went from one right entry to another. `check:tap-consistency` is the same before and after, 98.2% and
111 pairs, as it must be: it looks at spans.

The rule only orders entries, so it can also be tried without tapping, on every piece in
kana of all 152,571 indexed sentences by its spelling, or for an inflected one by its
dictionary form: of 675,824 pieces, 211,559 become right and 324 wrong. Of the 232,209 kana
spellings in the dictionary, 121 get another first entry.

In Bocchan は (437 taps), に (339), で (183) and も (174) lead, and are the particle now. と was
the particle already, and stays before 戸. な (136) goes from 菜 "greens" to the particle "don't",
which is wrong too where it is the な of 奇麗な.

**Together with "彼の is 彼 and の, not あの"**, which was made beside this one:

| taps                  | before either | this alone    | both          |
| --------------------- | ------------- | ------------- | ------------- |
| 33,484 of Tatoeba     | 25,063 right  | 27,297        | 27,398        |
| 37,411 in Bocchan     |               | 2,236 changed | 2,278 changed |
| the same in auto mode |               | 2,172 changed | 2,214 changed |

The two do not disturb each other. Against this change alone 103 taps differ in Tatoeba and 42 in Bocchan,
as many as that change moved by itself, and each has the span that it gives and the order of this one.
Five more become right than the two do apart, all on に: in 下に it was part of しもに, then 荷 "load", and is
the particle now. That section counts the same sample as 25,143 before, because it also takes a
right entry whose span does not cover the word.

**Books in kana.** Tatoeba writes everyday words in kanji, so it has hardly a tap on かえる for
帰る, but a book for small children has. So 44 stories from Aozora Bunko, most of them by 小川未明 and
新美南吉, were tapped at every character and the changes read by hand:

| text                              | characters | first entry changes | became wrong |
| --------------------------------- | ---------- | ------------------- | ------------ |
| 24 stories almost wholly in kana  | 43,066     | 2,868               | 119          |
| 16 with kanji, for older children | 26,635     | 1,531               | 59           |
| 4 wholly in katakana              | 3,970      | 155                 | 0            |

The first row was run with the new code; the other two are worked out from the taps before the change.
In the first row more than 2,000 became right: the particles, いました (304), 見る in all its forms, こと,
また, 来る, 行く and よく. The rest were wrong and stay so. What became wrong there is くも 雲 (32), もの 者 (14),
かえる 帰る (12), まい of まい日 (10), いや 嫌 (8), うたう 歌う, ひく 引く, なくなる 亡くなる and くらい 暗い (6 each), え 絵
(5), よ 世 and なり 鳴り (4 each), むく 向く (3), おく 奥 (2) and ね 根 (1); in the second row もの 者, うたう 歌う and
おく 奥.

**Everyday words that lose.** By how often the index means an entry in any spelling, the new first
entry is at least three times as frequent as the old one for 59 of the 121 spellings, and the old
one for these 32, which were right by the luck of a lower number. The old entry is second now, 成す and 者
are third:

- かえる 帰る to 蛙 "frog", おおい 多い to おおい "hey!", え 絵 to え "eh?", つき 月 to 付き, むら 村 to 斑 "unevenness",
  くも 雲 to 蜘蛛 "spider", ならう 習う to 倣う "imitate", おす 押す to 雄 "male", おっと 夫 to おっと "uh-oh"
- あい 愛 to 藍 "indigo", あん 案 to 餡, どく 毒 to 退く, まめ and マメ 豆 to 忠実 "diligent", ふん 分 to ふん "hmm",
  かね 金 to the particle, すいせん 推薦 to 水仙, ほうき 放棄 to 箒
- うたう 歌う to 謳う, とく 解く to the auxiliary, むく 向く to 剥く, うつ 撃つ to 鬱 "depression", なす 成す to 茄子,
  つぐ 継ぐ to 注ぐ, かむ 噛む to 擤む, つかえる 仕える to 閊える, さす 差す to 注す, ただす 正す to 糺す, とかす 溶かす to 梳かす
- もの 者, もっとも 最も and おろか 愚か, which are below

Where both are frequent it is a toss: やすい is 易い "easy" and not 安い "cheap", まく 撒く and not 巻く, とる
摂る and not 撮る (mostly 取る is meant), くらい the particle and not 暗い. And a noun spelled like a particle
comes after it, also where it stands alone: は 歯, よ 世, ね 根, え 絵, なり 鳴り.

帰る and 蛙 look to the dictionary as 琴 and 事 do: the second of each is common and marked. What else
it has, the JLPT level and the length of the word (`priority`), was tried and rejected, see below.

**Accepted, by name.** The counts are pieces in all the sentences:

- **もっとも** answers 尤も "but then", also where it is 最も "most": 71 lost and 4 won. In Bocchan it
  is 尤も nearly every time, 44 taps.
- **もの** answers the particle "indicates reason or excuse" where it was 者 "person": 52 lost.
  Almost always 物 "thing" is meant, and that is wrong before and after. So it is for most of the
  165 taps in Bocchan, but 親類のもの, 宿屋のもの, 今時のもの and a few more are people, and were right.
- **いや** answers 否 "no" and no longer 嫌: 50 lost and 46 won. All 8 taps in Bocchan are
  lost, on いやだ and いやに.
  いやな is 嫌 since JTN-289, and so is いや behind は, が and も.
- **つく** answers 点く "to be lit" for 就く: 31 lost and 14 won. Mostly 付く or 着く is meant,
  and first since JTN-289. So are 引く, 歌う and 噛む, for the three below.
- **なくなる** answers 無くなる "to be lost" where someone died, 亡くなる: 16 lost and 151 won.
- **なす** answers 茄子 "eggplant", and なされる 為す, for 成す: 15 lost and 3 won.
- **ひく** answers 轢く "to run over" for 引く: 10 lost and 23 won, and the 4 taps of ひかない in
  Bocchan. **うたう** answers 謳う "to extol" for 歌う: 9 lost. **かむ** answers 擤む "to blow
  one's nose" for 噛む: 22 lost and 2 won.
- The other 48 are on 21 words, none with more than 6: たとえ 例え, さす 差す, かね 金, おろか 愚か,
  はねる 跳ねる, むく 向く, のろい 呪い, とく 解く and rarer ones.
- **いる** alone goes from 射る to 要る "to be needed", and 居る is second: both are marked, and
  要る has the lower number. So does いられる, which both have. Forms that only 居る has, such as
  いて and います, are right on a tap. A drag also lets in entries that cannot take the ending: いました goes
  from 射る to 要る with 居る second, and いて and います stay wrong. All of these are 居る since "An inflected
  form is first the commoner verb".

**Rejected:**

- **Points for rare entries as well.** It changes 526 spellings, not 121, and 95 everyday words
  lose, not 32. Rare plants and animals are marked too, and one spelled in katakana scores
  like a common word found by its hiragana: トコロ goes from 所 to 野老 "yam", マチ from 町 to 襠
  "gusset", リッパ from 立派 to "seam ripper". ちょうちん 提灯 became a skewer of chicken, 44 taps in the
  stories in kana. It mends 185 more of the 675,824 pieces, and at most 5 more taps in a sample.
- **No marked noun before a common verb or adjective.** It keeps 帰る, 押す, 撃つ and 成す, and
  よう goes back from 様 to 酔う "to get drunk", which is 549 pieces.
- **A JLPT level as further evidence**, for N5 and N4. It mends 1,220 more pieces and
  loses 202 more, and 35 everyday words still lose. Like the term that was removed, it
  moves words that nobody asked about. That holds for points. Where the score is a tie the level is
  asked, see "Nouns in kana that score the same".
- **No points against a word of higher `priority`**, which is the shorter one. 20 everyday words lose,
  not 32, but よく goes back to 欲 "greed", また to 股 "groin" and いく to 幾: 2,762 pieces
  fewer are mended and 130 fewer lost.
- **Entries without a kanji form before the marked ones.** It loses ない and なかった from 無い
  to the auxiliary, and あの from "that" to the "say" of あの、すみません: 92 taps against 13.
- **Counting every mark the same, on whichever sense.** で goes back to 出 and もの to 物: it
  mends 2,157 taps and loses 8. These three are on the sample of 33,484, where the rule
  mends 2,247 and loses 13.
- **No mark on a later sense.** It mends 45 fewer, among them 見る, 来る and 行く, which
  answered 看る, 繰る and 幾 in みたら, くる and いく; in Bocchan 116 fewer.

### Nouns in kana that score the same

JTN-256. きょうは雨だ answered 京, きのう 機能, せんせい 先制 "first strike", ちち 乳 "milk" and いま 居間. 京 and 今日 are both common, spelled so and
headwords, and in a tie nouns kept the order of the dictionary. Of 386,000 nouns in kanji in the index of Tatoeba, each put in kana
and tapped alone, 84.5% had the right entry first, against 98.5% of the 525,000 that the page has in kana.

1. **The easier noun goes first**, by its JLPT level (`nounInKanaUsage`). Only in a tie, so no word passes one with better evidence, and
   as a tiebreak the level is right for nouns in kana, though not as points. With する behind it first a noun that takes it: げんしょうした is 減少
   and not 現象. That holds too where only the noun is matched, げんしょう|しつつ and |しはじめる, and in a drag over
   げんしょう alone (`SURU_BEHIND`). The forms of する are named there. Every し but that of しか, したがって and the like was tried, and took 昨日
   from きのうしごと, 来週 from らいしゅうしけん and 先生 from せんせいしずかに.
2. **A noun that also counts is first the noun**, ほん 本, えき 駅 and とおり 通り, which lost 240 points as counters. In kana, with no number
   near, only an entry that is a counter first loses them. 3本, さんぼん, 二駅 and 五皿 are as before.

They keep the order of the dictionary: a word in kanji; one kana alone, which is seldom a noun, or て of 持つて was 手 in 173 taps of the
books; what is no noun, なんて and ああ; and loanwords, or ホール is a hole. The spans, the furigana, the marks of saved words and the search do
not ask for this order. A drag does.

Every tap in automatic mode, before and after, judged by the index:

| 4,000 sentences each              | right before | right after |   won | lost | wrong both ways |
| --------------------------------- | -----------: | ----------: | ----: | ---: | --------------: |
| Tatoeba, its nouns put in kana    |       77.52% |      79.91% | 2,132 |  141 |             544 |
| the same, 4,000 other sentences   |       77.69% |      79.98% | 2,049 |  151 |             633 |
| Tatoeba as it is                  |       85.18% |      85.24% |    41 |    0 |              41 |
| the same, 4,000 other sentences   |       85.08% |      85.13% |    38 |    5 |              34 |
| the books, 118,962 taps, no index |              |             |       |      |     517 changed |

No tap changes its span. Of 24,827 first words in kana one does, for the better, いまも in いまも目にあり, since 今 and not 居間 is its front. In the books あたり 辺り, いま 今 and わけ 訳 are most of it, and what is left of old spelling, しき of 正しき, goes from one
wrong word to another. By the frequency of the words in Tatoeba, 362 readings are better first now and 119 worse, 49,600 occurrences for
1,600.

**Accepted, by name.** The word that was first is the second entry now, if nothing else is said:

- Two everyday words: せき 咳 to 席, そば 蕎麦 to 側, あめ 飴 to 雨, かじ 家事 to 火事, じしん 自信 to 地震, とし 都市 to 年, はち 鉢 to 八 (蜂 is third), すき 隙 to 好き, たより 便り to
  頼り, ひなん 非難 to 避難, いし 意志 to 石, まゆ 眉 to 繭.
- By a level that looks odd: へい 塀 to 兵, きし 岸 to 騎士, ゆうかん 勇敢 to 夕刊, とうさん 倒産 to 父さん, ていこく 定刻 to 帝国, かいじゅう 怪獣 to
  懐柔, がっしょう 合唱 to 合掌, もくせい 木星 to 木製, ひょうし 表紙 to 拍子, ていしょく 定食 to 抵触, とくてん 得点 to 特典.
- しょく 職 to 食, きょく 曲 to 局 and さび 寂 to 錆.
- The next by frequency: きゅう 急 to 九, but not きゅうに and きゅうな, しつ 室 to 質, してき 指摘 to 私的, せつ 節 to 説, とうしゃ 当社 to 投射, でんとう 伝統 to 電灯, どうき 動機 to
  同期, たよう 多様 to 多用, こじ 孤児 to 誇示, ふきょう 不況 to 布教, しば 芝 to 柴, げんそく 原則 to 減速, じっせん 実践 to 実戦. About 80 more are rarer, such as せいざ 星座 to 正座 and けいご
  敬語 to 警護.
- Where both take する, the easier may be the wrong one: かいてんしている 回転 to 開店, さいかいした 再会 to 再開, こうぎした 抗議 to 講義, ほかんした 保管 to 補完.
- In kana 思想 looks like しそう of する: せいようしそう is 静養 and not 西洋. So do 下, 左折 and 支店 behind きのう in a drag over that word alone, where a tap
  had 機能 before.
- The right word may go from second to third, where the first one was wrong before: おく 奥, after 置く and now 億, から 殻, after the particle
  and now 空, けん 券, after 兼 and now 剣.
- 棟, 射精, 部隊 and 殊勝 are listed as easier than 胸, 写生, 舞台 and 首相, and are far rarer. They count as having no level
  (`RARER_THAN_LISTED`). The levels come in part from a list of frequencies, and version 30 of the dictionary has them right, so this can go once phones have that.

**Not mended:** もの 物, うち 内, もっとも 最も and とる 取る lose by points, for reasons given above, and 火 and 日 share a level.
奇怪 has the level of 機械 and is second for きかい, after 機会. 神 is third for かみ, after 紙 and 髪.

**Rejected:**

- **First what is usually written in kana, then the level.** It wins 然う 398 times and loses そう "seeming", 不安そうに, 451 times.
- **The number of senses**, or that after the level: 15,027 won and 21,678 lost, and 1,012 more lost for 1,239 more won.
- **する in any sense of a noun**, not only the first: 相対 would pass 早退 in そうたいした, and 教授 享受.
- **Levels by twos**, or only a difference of two: 5,700 and 7,800 fewer won, for 600 and 1,600 fewer lost.

### How common a word is, and no longer how easy

JTN-265. The JLPT level stood in for the frequency of a word, in the search and where the words of a tap in kana are equal. It says how
hard a word is: 漢字 is N5 and 感じ N3, but かんじ is mostly 感じ. From version 32 the dictionary has `entries.frequency`, and both ask that,
on the scale of the levels, so that every other rule works as before. How it is made is in [data/README.md](../data/README.md).

- **An older dictionary, and the website's**, has no such column. There everything goes by the level as before. The update over the air
  is out long before the last phone has the new dictionary.
- **Only for a word in kana.** In kanji a tap still goes by the level, as the furigana does, and the two have to agree.
- **Points are as they were.** The frequency is asked where the level was asked: only between equals in a tap. So やすい is still 易い on a
  tap, which wins by points for being written in kana.

**The judge is another corpus.** The counts are from Tatoeba, so its sentences cannot judge them. These numbers are from the word list of
BCCWJ, NINJAL's balanced corpus of books, magazines, newspapers, questions and blogs, each of the six parts weighing the same. It names
the word and its reading, and was used for nothing but this. All 6,642 readings that several words share were tried, before and after,
both with the levels of the new dictionary. A reading is mended if its new first word is the more frequent one. Not judged are those with
a word that the list files under another, as 治る under 直る, and numerals, as it reads every digit as a word.

|                           | right before | right after | mended | broken | where one is twice as frequent |
| ------------------------- | -----------: | ----------: | -----: | -----: | -----------------------------: |
| search in kana            |       77.69% |      79.16% |    237 |    101 |                       188 : 52 |
| a tap on the word in kana |       75.85% |      77.10% |    237 |     94 |                       184 : 48 |
| search in English         |              |             |    790 |    265 |                      572 : 132 |

"Right" is by occurrences, and no fixed order can be right always: かん is many words. Of the 50 most frequent changes 44 are better in the
search and 45 on a tap. In English 8,893 meanings were searched that several words have, and 1,386 begin with another word: "to do" with
為る and not 遣る, "thing" with 事.

**The mix was chosen on Tatoeba and holds here.** Search in kana, by what the frequency is made of,
measured before the greetings got easier levels, which moved two of the readings:

| places in                                         |  right | mended | broken |
| ------------------------------------------------- | -----: | -----: | -----: |
| **Tatoeba 1/2, ranking of novels 1/4, level 1/4** | 79.17% |    236 |    101 |
| a third each                                      | 79.07% |    222 |     89 |
| Tatoeba and the ranking, half each                | 79.48% |    284 |    128 |
| Tatoeba alone                                     | 78.87% |    299 |    163 |
| the ranking plus twice Tatoeba, not as logarithms | 78.48% |    296 |    144 |

The second row breaks less for less, the third the other way round. The level stays in, as it holds the words of a beginner in place.

**Six words that were wrong in the plan, without a list by hand:**

- **やすい** is 安い in the search. Tatoeba's index has 易い 161 times, but 148 of them are the ending of 食べやすい, which no longer counts.
  In BCCWJ 易い by itself is there 4 times, and 安い 3,766.
- **かた** 方 and **いがい** 以外 are right, and **つく** is as before, 着く in the search and 付く on a tap.
- **うち** is 家 as before, in the search and on a tap. 内 is second, and has "one's home" and "I, me" too.
- **じしん** is 自身 and no longer 地震. By BCCWJ it is more than twice as frequent, so this is accepted.

**In Bocchan** 26 of 40,000 taps in automatic mode have another first word, and none another span. Three are right now, 着物は[き]られまい,
five are wrong, ふんどしを[し]めている with 閉める before 締める, and 18 were and are wrong, as しめた "got it!". In sentences of Tatoeba as they are, 5
of 12,004 taps on words in kana change: 扇ぐ, four letters, is lost to 仰ぐ, and the other was wrong before. So a page of ordinary text
is the same. What gains is the search, and text that has in kana what is usually in kanji.

**Accepted, by name.** More frequent was 切る for きる (now 着る), 年度 for ねんど (粘土), 間 for ま (魔), 州 for しゅう (週), 決勝 for けっしょう
(結晶), 済む for すむ (住む), 共産 for きょうさん (協賛), 注 for ちゅう on a tap (中), 先発, 再現, 自主, 意義 and 用語. ご is 御 and not 五, きゅう 急 and not 九: whoever types a number in kana finds it
second. かみ is 神 in the search, three times as frequent as 紙, which has more weight here by a hair and stays first on a tap: 神 has more meanings, and
a meaning is a tenth of a point. In English "love" begins with 愛する, and 愛 is second, "address" with 話しかける and not 住所, "wave" with 振る and not
波, and "right" with 正しい and not 右. むし is 無視 in the search, which is a little more frequent than 虫, and 虫 on a tap. The search for いった begins with 言う and no longer
with 行く, which is a third as frequent. And what `meant-in-kana.ts` leaves open is now open to another order: 返事を言いわずらった was 煩う only
by default and is named there. The other words of that list answer as before where it does not name them, 30 places were tried.

**The new levels and the frequency together**, dictionary 33 against the one before with its migrations, on the same app. The search was
asked for 26,475 readings and spellings of common words, and the right word is first for 98.4% in kana (96.8 before) and 99.6% in kanji
(99.5). 227 and 12 are mended and six broken, all accepted: きり gives 切り before 霧, どく 退く before 毒, うちわ 団扇 before 内輪, したい no longer
begins with 死体, 各 gives 各々 first and 許 許り. Of 33,700 taps in 2,000 sentences of Tatoeba 13 are mended, and すんで in すんでしまった is 住む
and not 済む. In Bocchan 34 of 37,411 taps have another word: 8 are right now, as in 着物は[き]られまい and くぐり[た]くなった, 5 are wrong,
ふんどしを[し]めている with 閉める, and 21 were and are. None of its readings changes. Of the 24,547 spellings in kanji of words with a level one
is read differently, 擦る こする and no longer する, which is right for the eyes and wrong for a match.

**Rejected:**

- **`list_rank` for both**, the order of the word lists. It goes by level first, so 漢字 stays before 感じ: 149 mended and 23 broken by
  Tatoeba, where this has 259 and 39.
- **No suffix behind a noun either**, 先生 of 田中先生. It changed 10 of the 6,642 readings and mended one less, and 以外 lost 90 of its 134 uses.
- **A lead for the meaning as it was typed**, "love" before "to love". A lead of five points changes 29 of the 8,893 meanings, 16 for the better and
  7 for the worse, with "address" and "wave" among the better ones. It would also change the answers of older dictionaries.
- **Words without a level** too. 29 more readings are mended by Tatoeba, none broken; it waits.

### An inflected form is first the commoner verb

行った answered 行う "to perform", 分かった 分かつ "to divide", あった 会う "to meet", いない 以内
"within", しまった "damn!" (JTN-188), and the furigana had おこな over 行った and い over 入って.

Several words can have one inflected form. The tie was settled in two places, neither of which
knew the words:

- **Between dictionary forms**, 行う, 行る and 行く for 行った: the scores of the candidates were equal, and
  the first deinflection rule won. This was so in the tap, the drag and the furigana.
- **Between entries of one form**, いる and はいる for 入る: equal again, and the lower entry number won.

Both are now settled by evidence of how likely a page means a word (`usage.ts`), asked in this
order and only where everything before it is equal. The two questions share most of it, but not all:

1. **Common** in the dictionary.
2. **Spelled so.** In kanji, whether this is a usual spelling of the word: 着く is つく, and はく only as a
   rare one. In kana, whether the word is written in kana: ある before 会う.
3. **The headword, between entries of one form only.** 反る is そる, and かえる under 返る. The furigana asks this
   too, so the two agree on 空いた and 反った. Between two forms it says nothing: 下りる is listed second,
   under 降りる, and is still likelier than 下る in 下りました.
4. **The JLPT level.** 分かる is N5 and 分かつ N2, 覆う N3 and 覆る N2. Between entries of one form it counts by twos,
   N5 with N4 and N3 with N2, since words of one spelling are ranked by the spelling: それる is N2 and
   はぐれる N3, and それる is the more frequent 逸れる.
5. **The number of senses**, which is more for the commoner word: 居る before 要る, はいる before いる, 泣く
   before 鳴く.

What it does not do:

- **Only candidates of one ending trade places.** される is a verb of its own in されて and する in one step more,
  and stays first. A candidate that is no word keeps its place. When those took part, 済まない passed
  済む at 済まなかった, 儚い 履く at はかなかった and 幼い 押す at おさなかった.
- **Nouns are not told apart**, and keep their place: 向う is むこう and not 向かう, which was settled above. In
  kana a verb goes before nouns that are all harder, 良い before 宵, and はる stays 春. The
  furigana tells two nouns apart, by the rule of "The furigana of a noun is first the usual word".
- 居る is marked as a rare spelling of いる only because いる is mostly in kana. It counts as usual, or
  居た would be おった.
- The furigana takes a verb only for an ending that it can have, as the tap does. 解った is not 解く.

**Kana that also spell a noun.** いない is 以内, した 下 "under" and きた 北 "north", and an entry as written
beats an inflection. It gives way now where it would be in kanji and the verb would not, with
three exceptions: the noun is the easier word, むこう 向こう and not 剥く; the form is a stem or an order, とき 時;
or it is ～ず, みず 水. A word that is only an interjection, しまった and やった, gives way unless a sentence begins
with it. The noun is the second result of a drag.

Of the 1,823 kana spellings of common nouns of N5 and N4, all tapped, 12 go to a verb: した, きた, いない, いよう,
いたい, みたり, やろう, くれない, うむ 生む, and はく 履く, ふく 吹く and たつ 立つ, which were other verbs before.

#### Measured

With the JLPT levels of dictionary version 27. The level was in no score before, so "before" is
the same with the old ones.

|                                             | before | after  | won | lost |
| ------------------------------------------- | ------ | ------ | --- | ---- |
| Tatoeba, 33,484 taps, right entry first     | 27,478 | 27,861 | 421 | 38   |
| a fresh sample, 33,466 taps                 | 27,281 | 27,651 | 399 | 29   |
| furigana right, by word, 6,595 in the first | 6,397  | 6,428  | 34  | 3    |
| the same, 6,550 in the fresh one            | 6,361  | 6,382  | 24  | 3    |

The rule was chosen on every form in all 152,571 indexed sentences, 825,898 pieces, worked out from
the candidates of each form without the text around it. Both samples are part of these, so neither
is an independent test. The books below are nearly one: reading them found 居る おる, 向う 向かう and
むこう 剥く, which Tatoeba hardly shows, and the rule was mended for those three. みず, はる, 済まなかった, 覆った and
下りました were found by tapping every form that two words share.

Of the pieces 772,805 are right before and 795,160 after, 22,980 won and 625 lost. した (7,428), して (3,603), いる
(1,336), 行った and its forms (1,324), よい (1,053), きた (973), 入る (742) and あった (717) are most of it.

Of 14,345 forms that two entries share, one of them common, all tapped, those that go to another word
were read. The tap contradicts the furigana above it in 37 of 5,527 in kanji, and did in 338. Four of
them are new, as the tap has changed and the furigana takes an entry spelled just so: 降って ふる under くだって,
難くない にくい under かたくない, 弾ける ひく under はじける and 捲れる めくる under まくれる.

| population                                         | size   | changed |
| -------------------------------------------------- | ------ | ------- |
| taps in Bocchan, word mode, in 251 places          | 37,411 | 758     |
| the same in auto mode                              | 37,411 | 758     |
| taps in six stories mostly in kana, in 208 places  | 23,663 | 775     |
| surfaces of `test/corpus/bocchan.txt`              | 67,299 | 31      |
| furigana on its pages                              | 7,783  | 49      |
| furigana on 400,000 characters of the Aozora works | 78,158 | 408     |

Of the 49 on Bocchan's pages 43 are right now, 25 of them 行っ, and 6 were right and are wrong: 入らない and
入らぬ in the sense of 要る (5) and 念の入った.

`yarn check:tap-consistency`: 98.2%, 111 pairs, as before. `yarn sweep:render`: 33 of 100 chunks changed,
by the readings above.

#### Accepted, by name

In the two samples 67 taps were right and are wrong: 通う to 通る (17), 患う to 煩う (7), 抱く to だく (6), 押さえる to
抑える (6), 経つ to 立つ (5), がんばって to 頑張る (5), 起きる to 置く, 効く to 聞く, 治まる to 収まる and 得る to 売る (4 each),
行う to 行く (3) and 腫れる to 晴れる (2).

The counts below are pieces in all the sentences, lost and won by the same choice:

- **行う is 行く in 行った, 行って and 行っている**: 52 lost, 1,324 won. No word of context settles it. を in front
  is as often the road, 道を行った: 行う first after を would win 60 back, with other verbs, and lose 46.
- **会う and 合う in あった and あって are ある**: 140 lost, 717 won. **出会う in であった is である**: 13 and 508.
- **抱く is だく, also for a feeling**, 不快を抱いて: 72 lost, 3 won. In the Aozora sample 5 of the 12 are だく.
- **通う is とおる in 通って and 通った**, 学校に通っている: 47 lost, 84 won. In the Aozora sample 20 of 23 are とおる.
- **In kana, a verb for its namesake**: たつ 立つ for 経つ (43 lost, 25 won), きく 聞く for 効く (26, 24), おごる 驕る for
  奢る (21, 0), おさまる 収まる for 治まる (18, 2), おこる 怒る for 起こる (15, 6), いる 居る for 要る (15, 1,336), ふく 吹く
  for 拭く (13, 3), うる 売る for 得る (13, 0), おさえる 抑える for 押さえる (8, 0), すます 澄ます for 済ます (7, 0), わずらう
  煩う for 患う (7, 0), なおる 直る for 治る (5, 0), たたえる 湛える for 称える (4, 0), はれる 晴れる for 腫れる (3, 2), くむ
  組む for 汲む (3, 0), さく 咲く for 裂く (3, 0), ふりだす 振り出す for 降り出す (3, 0), つとめる 勤める for 努める (3, 7),
  あつい 熱い for 厚い (2, 0), さわる 触る for 障る (2, 6) and のぞく 覗く for 除く (2, 5).
- **In kana, a form for another verb's**: 置く for 起きる in おきます (6, 35), 吐く for 点く in ついた (6, 13), 張る for 這う
  in はった (4, 6), 読む for 呼ぶ in よんだ (4, 1), とく for 退く in どいて (3, 0), 依る for 酔う in よって (3, 1), 居る おる for
  降りる in おります (2, 105), でかい for 出かける in でかければ (2, 0), 売る for
  撃つ and 打つ in うった and うって (2, 0).
- **In kanji**: 留める とどめる for とめる (6, 1), 吐く はく for つく (4, 12), 得る える
  for うる (4, 83), 断る for 断つ in 断った (3, 71), 入る はいる for いる (2, 742), 脅かす おびやかす for おどかす (2, 9), 難い
  にくい for かたい (2, 11).
- **A verb for a noun or an adverb**: きまって 決まる for 決まって (6, 1), した する for 下 (5, 7,428), まるまる 丸まる for
  丸々 (4, 0), あく 開く for 悪 (2, 4). がんばって is 頑張る and no longer the cry inside a sentence: 21 lost, against
  1,225 of しまった and やった. These two are not in the counts above, which see no text. ああやった！ and
  あっしまった！ are the verb too, as something stands before them.
- The other 13 have one each: 扱う, 建てる, 設ける, 巡る, 移す, 侵す, 卸す, 埋める うずめる, 打ち壊す, 遣う, 取っ手, 升 and 期待.

**Not in Tatoeba, or not by enough to count**, found by tapping those forms and every kana spelling that is also
a form of another word:

- **擦る is する**, right for マッチを擦った and wrong for 目を擦った, which was こする. する is the easier word.
- In kanji 点した is さした for ともした, 集らない たからない for あつまらない, 脹れた ふくれた for はれた, 惚けた とぼけた for ぼけた, and 極めた
  きわめた where Bocchan has きめた.
- In kana きている is 来る for 着る, あきました 開く for 飽きる, かっている 買う for 飼う, ぬっている 塗る for 縫う, もえる 萌える for
  燃える, はなす 話す for 放す, からなければ 駆る for 刈る, うえる 植える for 飢える, よむ 読む for 詠む, and others of the kind, always
  the easier or the one of more senses.
- ひこう 非行 and 飛行 are 轢く, and がろう 画廊 がる.

**The books**: the stories in kana lose 12 places of 208: まきわく 枠 to 沸く (5), お腹がなおれば 治る to 直る (2), and one each of
燃える to 萌える, 移す to 写す, 呼ぶ to 読む, 押さえる to 抑える and 飼う to 買う. In Bocchan 極めて きめて is きわめて (2 places),
言付けた いいつけた is ことづけた, 顔が腫れて is 晴れて, 口留め とどめ, and 入らない as in its furigana. Of the 408 readings that
change in the Aozora sample about 35 are lost: 入る is いる in 念の入った, 察し入る, 夜に入る and 入らせ給へ (about 12 of
79), 抱く is いだく for a feeling (7 of 12), 了った is しまった (5), 通う (3), 断つ in 麺類を断って and 出口を断って (2 of 5),
点す ともす (2), and one each of 埋める うずめる, 弾く はじく on an abacus, 解せぬ げせぬ and 戦争を行って.

What is first in an unresolved toss is not what is meant: とった is 摂る where it was 問う, and mostly 取る is
meant. いった is 行く, 266 pieces, and as 言う, 192, it is wrong before and after.

**As before, right or wrong**: 開く is ひらく, and あく in ドアが開かない is 96 pieces that a finer level would win for 161
that it would lose. 空く is すく. つまらなかった is 詰まる, たまらなかった 溜まる and かなわなかった 叶う: where a verb's past
negative meets an adjective in ない, the verb is meant 86 times and the adjective 27.

**Marking saved words**: with 来る saved, 来なく is marked in 家来なく and 本来なく, as 来なかった in 従来なかった was, and こまい in
そこまい.

#### Forms of 来る

来そう was read きたそう, as the volitional of 来す, and 出来そう でかそう. The rules know そう, まして, まい, ねば and
ん after 来 now, and 来ず, 来ぬ, 来なく and 来なくて, which only the kana had. The same forms of 出来る are read でき.
In kana そう, まして, まい and ねば are known as well, and made no wrong tap in any of the texts.

**こん is not くる in kana.** It was tried and taken out. It made ついてこん of ついて|こんな and もってこん of
前もって|こんな, and won one 戻ってこん in all the texts. In the search of the dictionary screen 来る stood above
今月 and 今日 for こん. So 来ん is known in kanji only, and `readingOfKuru` gives its こ by itself.

**Not mended:** 来やがった, 来ねえ, 来ざる, 来とる (until JTN-321), 来つつ, 来な, 来なよ, 来やすい, 来ちまった and 来続けた are a lone 来, らい. 来すぎた
was きた (until #417), and 来りゃ and 来り are く. No verb has rules for these endings, and one for 来る alone would be a list of
its own.

#### Rejected

Won and lost are pieces in all the sentences, against 22,980 and 625:

- **One order for both questions**: 22,988 and 634. 覆った is くつがえった and 下りました くだりました, both ordinary words that
  were right.
- **The exact level between entries of one form too**: 23,094 and 835, before the two questions were told apart.
  開く becomes あく, なく 鳴く, すむ 住む and 逸れる はぐれる. The next four were tried at the same time:
- **The level before the spelling**: 22,736 and 761. **No level**: 22,553 and 779. **No senses**: 20,366 and 332,
  and いる stays 要る.
- **No headword**: 23,005 and 639, and 空いた and 反った are one word in the tap and another in the furigana.
- **A verb before every noun in kana**: 22,973 and 637, and はる is 張る.
- **`priority`**: it is the same, 65, for 行く and 行う and for 居る and 要る, and otherwise higher for the
  shorter word.
- **The best candidate whatever its ending**: される loses to する, about 1,400 pieces.
- **The frequency rank from `data/jlpt-words.csv`** in place of the level and the senses: 23,131 and 651, the
  best of all, by 125 pieces. It is not in the dictionary, and a column for it is a download of the
  whole file for every reader.
- **Nouns by the same evidence**, tried with the exact level: 24,959 and 4,172. ない goes from 無い to the auxiliary, 2,544 pieces.
- **Stems and orders against nouns too**: 23,858 and 1,806. とき 時 becomes とく, 1,127 pieces.

### A particle before する is a word of its own

A tap on the し of 仕事をした answered を, over all of をした, and so did a tap on を (JTN-189). する may follow
any noun, so the rules strip it and take what is left, を, for the noun. に in にできなかった, は in
はしない and から in からできている were the same. A drag over はしない answered 走る, and one over がした 臥す.

The span is right about one thing, where the two words meet. So it still wins against the others as
it did, and then answers only the side that was tapped: を, or した from する (`splitBeforeSuru`). No tap
changes but those that got a particle and する in one.

- **A particle** is の, が, を, に, は, へ, と, も, や, か or で, or a common entry that is a particle and at most a
  conjunction, phrase, interjection or prefix besides: から, まで, だけ, ばかり, のに, とは, でも. ほど is a noun as well and is not one, and
  やら and ばかし are not common, so ゲームばかししてる stays as it was.
- **Any other single kana**, 酢 in すする or さ in さしている, takes no する either. Another reading of the span is the
  answer there, 啜る and さす, and where it has none the two are split.
- **Entries of their own stay** where they are common or a conjunction: として, とする, もしくは, 音がする, 恋をする,
  しかしながら. にして, をして, にせよ and からして are entries too, but rare ones, and the tap splits them as it must in 仕事をして.
- A drag asks the same, and there a common word goes first that has
  the span as a form of its own, 押す for おした. A drag gives both words if it reaches
  into する, and neither again if it was shown.
- **A drag that begins after the particle** gives する, unless a longer word begins there: 親しい in 彼の[したしい友], 鋭い,
  出来事, 支度. A drag that begins inside する,
  し[た。], gives する and not 下, and one that begins inside から, か[らできている], gives から and できる.

| taps, right entry first | before | after  | won | lost |
| ----------------------- | ------ | ------ | --- | ---- |
| Tatoeba, 33,484         | 27,861 | 28,088 | 227 | 0    |
| a second sample, 33,466 | 27,651 | 27,816 | 165 | 0    |

Another 198 of them had the right particle over the wrong span, or were wrong and stay so. In Bocchan 481 of 37,411
taps change, in 144 places, and 168 of 23,663 in six stories mostly in kana, in 45 places. All were read, and none is
worse. Only the taps that a noun with する answered were run again, as nothing before that answer has
changed: 1,304 others beside them came out the same. The furigana does not ask this and is the same.
`yarn check:tap-consistency`: 98.2%, 111 pairs, as before. A drag of 40 characters makes 1% more queries.

Read as well: 3,016 forms, 71 kana and 33 particles before 29 forms of する and できる. The tap, the drag
and the first word of a paragraph answer another word in 460 of them, and did in 1,199. The rest are mostly
fragments that no text has.

Drags in Tatoeba sentences: of 1,500 that begin with a word like する after a particle 397 change, of 500 that begin
inside する 84, and of 400 that begin inside a longer particle 340. する is there now where the particle was, or a wrong
verb. No word that was right at the start is lost.

**Accepted, by name:** rare verbs written in kana, in a drag and as the first word only, where the tap had the particle
before: 臥す and 臥する at がした, 模する at もする, 伸す at のした, 圧す at へした, 醸す at かもした, 枯らす at からした, 物する at ものした,
位する at くらいした and 介する at かいした. None is in the samples or the books. かいして 介して in kana was 匙 on a tap and is かい and する.
ごしよう in ごしようください was 御 and is 誤使用. A tap on し in 会員にしたい is した, of a span that was にした,
and not したい. まできました "came as far as" is still wrong, ま 間 before and 摩する now.

**Rejected:**

- **Refusing the particle as a noun**, so that the span loses. The next best span is then a worse one:
  は in 心配はしない became 橋 "bridge", for はし, かり in ばかりしている 雁 "goose", and から in からできている 殻 "shell".
- **A filter on every noun with する** was rejected before, see "正直にしていれば", and still is.
- **Splitting at any single kana.** すする became 酢 and する.
- **する before any longer word where a drag begins.** 彼の[したしい友] became した, 尿 and 友, and 出来事 became でき and 毎.
- **Rare entries before the split everywhere.** をして is one, and 仕事をして would be one word again.

### The furigana of a noun is first the usual word

出来 had しゅったい over it, 下手 したて, 市場 いちば, 空 から, 秋 とき and 数 しばしば (JTN-199). Two common nouns can
have one spelling, and where the resolver's rank was equal, the lower entry number won. 141
spellings have such a tie, 63 of them compounds. The tie is now settled by this evidence
(`nounReadingUsage`), asked in this order:

1. **Not first an affix or an expression.** 通り is とおり, and どおり only behind another word. 疎か is おろそか, and おろか
   first "not to mention", behind は or も.
2. **Spelled so.** The spelling is marked common for this word: 何時 is なんじ, and いつ only as a rare spelling.
3. **Not a word of kana**, for a compound: 忠実 is ちゅうじつ, since まめ is mostly in kana. A lone kanji is not
   asked. 側 is mostly read そば, though そば is mostly in kana.
4. **No other common spelling**, again for a compound: 人事 is じんじ, since ひとごと is also 他人事. But 眼 is め, though
   め is mostly 目.
5. **The JLPT level**, step by step: でき N3 before しゅったい N2, へた N5 before したて N2. For two verbs of one spelling it counts by twos.

The resolver's rank comes first as before, so a lone kanji is still kun (since JTN-190 only where no
other word is the usual one). A noun and a verb do not
trade places, and neither do two words that are not common.

**Only a word as it is written.** With する or with a number in digits the old choice stays, since it can be
the other word: 心中 is しんちゅう and 心中する しんじゅうする, 出来 でき and 出来する しゅったいする, 一行 いっこう and 1行 いちぎょう
(いっこう with counters shown, from their table, as before). Only a stem in でき counts as written: 空できらきら is 空で and
きらきら, and nearly never 空できる. The cost is 何時できそう and 何時できあがる, いつ before and なんじ now. With another form of
できる the old choice stays, also where で is the particle: 市場できた is いちば.
Longer words that take their level from the word in front keep it too, 主な and 下手すると.

**Only the furigana.** The order of a tap's entries is as it was. See "Rejected". (A lone kanji on a tap
follows it since JTN-190.)

#### Measured

The index of Tatoeba gives the reading of these words. The furigana was painted on every indexed
sentence with a word that the change or one of its steps can touch, 2,134 of 152,571:

| rule                     | won, against no rule | lost |
| ------------------------ | -------------------: | ---: |
| **as it is**             |                  915 |  123 |
| without step 1           |                  926 |  428 |
| without step 2           |                  779 |  160 |
| without step 3           |                  910 |  158 |
| without step 4           |                  909 |  122 |
| without step 5           |                  427 |   80 |
| step 5 by twos, as verbs |                  753 |  117 |

| population                                           |   size | changed |
| ---------------------------------------------------- | -----: | ------: |
| spellings of two or more entries                     |  3,607 |      47 |
| longer words that hold one of the 47, and する forms | 10,439 |       0 |
| surfaces of `test/corpus/bocchan.txt`                | 67,299 |      24 |
| furigana on its pages                                |  7,783 |      32 |
| furigana on 400,000 characters of the Aozora works   | 78,157 |     429 |

In two samples of 2,000 Tatoeba sentences, by word: 6,428 of 6,595 right before and 6,440 after, 14 won and 2
lost, and 6,382 of 6,550 before and 6,387 after, 7 won and 2 lost. No surface gains or loses a reading. Of
the 32 on Bocchan's pages 23 are right now, and 9 were right and are wrong. Of the 429 in the Aozora sample
about 40 were right and are wrong, and more are wrong both times, mostly inside names, 長良川 and 甲賀.
`yarn check:tap-consistency`: 98.2%, 111 pairs, as before. `yarn sweep:render`: 23 of 100 chunks changed, by the
readings above.

The exact level is much the better for nouns: by twos 出来 and 床 stay as they were. Step 4 decides
two words, 人事 and 大家. It wins little in Tatoeba and is there for 人事, an ordinary word that would be wrong
without it. Step 1 does the same for 疎か, which is in none of the texts.

#### Accepted, by name

All 47 spellings with a new reading were read. The counts are words in the sentences that the
change loses and wins:

- **故郷 is こきょう and no longer ふるさと**: 62 lost, 3 won. Half of all the losses, and the index may be stricter
  than a reader: both readings are in use, and the 14 places in the Aozora sample can be read either way.
  ふるさと is mostly in kana (step 3), is also 古里 (step 4) and has the lower level.
- **寒気 is かんき, not さむけ**: 10 lost, 1 won. 寒気がする is wrong now. Nothing but the level tells the two apart, and
  it misleads: that of さむけ (N1) is from another list than that of かんき (N2), though さむけ has the better rank,
  5,974 to 11,526.
- **何時 is なんじ, also where it is いつ**: 15 lost, 160 won. 何時帰るか. The index also has いつ for some that are なんじ.
- **市場 is しじょう, also for a market in a town**: 13 lost, 48 won. **空 is そら, also for から**: 11 lost, 172 won. 空の箱.
- **床 is ゆか, also for a bed**: 5 lost, 95 won. 床につく is a word of its own and stays とこ. Old prose means the bed
  more often: all 7 places in Bocchan, and about half of 23 in the Aozora sample.
- **一行 is いっこう, also for a line of text**: none lost and 44 won, but one lost in Bocchan and one in the Aozora
  sample. It is wrong in 一行目, 最後の一行 and 一行空ける, which Tatoeba does not have. The counter table was not made
  the first choice because of 一行目 (see "2時 is two o'clock before it is a four-hour watch"). In Tatoeba
  the party of people is the more frequent by far. The table says いっこう too, so with counters shown 一行 is a counter now, and has its
  furigana at every level.
- **共 is とも, and ども behind a noun is wrong now**: 小僧共 in Bocchan, and けれ共 and あっし共 in 8 of 9 places in the
  Aozora sample. Without step 1 it would be right, and 通り wrong.
- **面 is つら and no longer おもて** (めん since JTN-190): 1 lost. Right in all 8 places in Bocchan, 面の皮. In the Aozora sample about as
  many are lost, 武蔵の面, as won. Modern text means めん, 47 times, which it gets neither way.
- **大家 is たいか, also for a landlord**: 2 lost, 6 won, all six a master of some field. Today a 大家 is mostly the
  landlord, and 大家に家賃を払う, 大家と相談 and アパートの大家 were right before. It is the price of step 4. 大家さん is a word
  of its own and おおやさん.
- **直に is じきに, not じかに**: 1 lost, 5 won. 直に触れる is wrong now.
- One lost each: 出来 for しゅったい in 重版出来 (8 won), 心中 しんちゅう for しんじゅう (1 won), 細々 ほそぼそ
  for こまごま (1 won), and in the Aozora sample 罰 ばつ for ばち (7 won), 緒 お for いとぐち and 背 せ for せい. 何分 なんぷん for なにぶん lost
  2 of 3 there, and won 9.

The level shown is that of the new word: 秋 is N5 and was N3, and 何時 N3 and was N5.

The other new readings are better, 下手, 秋, 数, 象, 甲, 経, 兵, 長, 祖, 盤, 菌, 仮名, 人前, 守り, 和やか, 主, 刻々, 刻刻, 相対, 段段, 数数, 一一, 否 and 脊, or
no worse, 何方 どなた, 如何 いかが, 細細 ほそぼそ, 虚 そら and 斗 と.

**Not mended.** 縁 alone stays ふち: えん is not marked common, and the examples are even, 4 and 4. 上下 stays
うえした where じょうげ is meant, and 柄 え for がら: nothing above separates them. 本 もと and 僕 しもべ are no ties: see "A lone kanji is the word it is the usual
spelling of".

#### Rejected

- **The headword**, which orders verbs of one spelling. Compounds that tie have it in common, as the
  resolver's rank asks it before: 人事 heads both its entries, and so does 疎か. Of the lone kanji it changes only
  眼, to まなこ.
- **A na-adjective before a noun**, for 主 おも. 主な and 主に are words of their own and right without it, and 主
  alone is ぬし in 声の主.
- **Step 3 for a lone kanji too**: 側 becomes がわ. In all the sentences that is right 39 times and wrong 34,
  but in the two samples it lost 4 and won none, and about 13 to 8 in the Aozora sample. 丈 becomes たけ, and
  それ丈け is だけ.
- **The number of senses after the level**: 上下 and 柄 become right, 一足 and 紅葉 wrong.
- **The same order for a tap.** Tried on every tap on such a word in the two samples: 24 won and 8 lost, 何時,
  市場, 故郷 and 細々 2 each. No pure gain, and a tap shows both words. Since JTN-259 a tap has it for 何時 alone.
  Taken since JTN-289, counted on the whole index and without 市場, 故郷 and five others: "A tap has the word first
  that the furigana reads".

### The furigana of a form is of a word that has it

2026-12-29, JTN-234. 向って had むこ over it. 向う is listed for the noun むこう and for the verb むかう, the furigana kept
one entry for each spelling, and nothing asked whether it can take って. Fewer kana than today are not the fault:
終る, 変る, 当る, 起る, 行なう, 表わす, 落す, 暮す and 分る were right in every form tried. In 75,399 forms of the verbs and adjectives of
the dictionary, 174 of 93 spellings had a reading that no entry of that form has: 居ります いります, 勝てない まさてない, 切なかった
きなかった, 祝して いわいして, 理解させる わかさせる, 話している はなししている.

1. **Among the entries of one spelling, those that take the ending are asked first.** Before する all nouns are, since
   any noun can stand there: 相対して stays あいたいして, though only そうたい is listed with する.
2. **Among the words that a form can be of, one that inflects otherwise is left out if another takes the ending**, 勝る for
   勝つ. A noun or an adverb yields only to a word that is as few endings away. 話 with する yields to 話す, but
   仲良くしよう is なかよく and not 仲良い, and 極まってる stays きまってる, as Soseki has it.
3. **A verb such as 開ける has the potential without ら as well**, 開けれない and 過ぎれない. The rules undid it for godan verbs only, so
   that it was a form of 開く, ひらけれない. They know it now, see "The potential of an ichidan verb without the ら".
4. Where no word takes the ending all stays as it was: 野球して.

The second rule is `withoutImpossibleForms` in `usage.ts`. It knows nothing of the furigana, so that the tap can ask it.
A tap asks it as well, for one case, see "話している is 話す, and not 話 with する". It still answers 祝して with 祝い.

| text                       | readings printed | impossible before | after | changed |
| -------------------------- | ---------------: | ----------------: | ----: | ------: |
| Bocchan                    |            7,471 |                16 |     3 |      13 |
| Aozora, 400,000 characters |           22,632 |                24 |     1 |      23 |
| Tatoeba, 20,000 sentences  |           67,440 |                20 |     1 |      19 |
| the 75,399 forms           |           75,399 |               174 |     3 |     276 |

The five that are left in the texts are right: 極まってる, 胡座する あぐら and 来れてない. The three forms are 獲れない えれない, 獲る える without its ら,
where とれない is meant, as before. All 55 changes in the texts were read, and 53 are better. Of the forms 175 have
another reading, a few a worse one that is named below, and the rest another level or pattern. Of the 67,299 surfaces of Bocchan 23 change, and `yarn sweep:render`
has 11 of 100 chunks changed. No more queries, and no difference in time that could be measured. The marks of saved words follow what is printed: 向って, 居り,
勝てない and 話している are marked again, and 話 in 話している no longer.

**Accepted, by name:** 翔けて has はばた where it had か, since the dictionary has no class for 翔ける that takes て. 点て was ともて
and is たて, in 燈明が点て, and neither is right. 作して is なして and no longer さくして. More were found by trying words, three of them
in none of 1.5 million characters:

- **礼した, 礼して and 礼します have らい** and no longer れい: 礼す らいす is as near as 礼 with する. 礼する still has れい.
- **没した, 没して and 没します have もっ** where they had ぼつ, and ぼっ is right. 没している is ぼっ now.
- **仲良ければ has なかい** and no longer なかよ, as 仲良かった had before: なかいい is the first reading of 仲良い.
- **居りゃ has お** and no longer い, once in the books, 友達が居りゃ. Either can be meant.
- **入れり has はい** and no longer い, once in the books: 入れる has no form in り.

That a word is rare is no reason to leave it out here: 祝す しゅくす is not common either, and 祝して would be いわいして again.

### 指示した is しじした, 消すため is けすため and もう食べた no う食

Three faults in everyday sentences, found by comparing every word of Tatoeba with its index (JTN-294).

- **A verb in す that is hardly ever spelled so yields to the common noun with する** (`isNounBeforeSuru`). The dictionary lists 指示す as a rare spelling of
  指し示す, 感染す of 移す and 脱出す of 抜け出す, so 感染した was うつした, on the page and on a tap. Of the 366 such spellings 11 change: 感染, 伝染, 絞殺, 指示, 描写,
  突出, 脱出, 噴出, 奮起, 解明 and 書記. The verb stays where the spelling is a usual one or the headword, 相対す, where the noun is not common, 産出, or has no
  する, 組合した, where both are read alike, 貸出した, and in every form that only the verb has, 感染さない, 噴出そう, 噴出す and 噴出すな.
- **消すた and 消すよ are no forms of 消する.** 消すため and 消すように were read しょうす, 表すため ひょうす and 記すため きす, as the rules undo た and よう of a verb in
  る, and 消する is listed. The page falls back on a form that its word cannot have, see above, and no longer does so for a word in する that does not go on
  with る, れ or りゃ.
- **う食, tooth decay, does not end in 食べる, 食う or 食らう** (`cutsFormOfEat`): もう|食べた and そういう|食べ方 were しょく.

Measured on all 991 sentences of Tatoeba and the books that the rules can reach: the furigana of 105 changed, and all are right now, 食 38 times, 脱出 23,
感染 15, 指示 14 and 消す 7. Of 3,150 taps there 221 changed. In 1,100 other sentences, 400 of them with another verb in す, nothing did.

**Accepted, by name:** 風邪を感染した and 伝染しちゃう are かんせん and でんせん, also where a novel means うつす, as nothing in the form tells. A drag over exactly
指示す of 指示すべき answers 指し示す. In old prose a tap on せる of 感染せる answers 競る, and せんと of 描写せんとする 遷都, where it was the wrong verb.

**Left as it is:** 産出した うみだした, 突出しすぎ つきだしすぎ, 説明しだした ときあかしだした, where 説明し is listed for the noun 説き明かし, and 雪がない すすがない, a form
of 雪ぐ.

### いい天気 has the kana of the page, and 降って is ふって

The second part of what the comparison with the index of Tatoeba found (JTN-294).

- **Of the readings of an entry the page has the one with its own kana** (`readingAsWritten`). いい天気 is listed under よいてんき and 調子がよい under ちょうしがいい, and
  the first reading was printed over both. Without such kana, 良い天気, the first stays. いい has no forms, so とても良く, which had いく, is よく. The pop-up of a
  tap asks the same function for the reading beside the spelling it shows. ひと度 is ひとたび now, not いちど, and 行かなくちゃ no longer いかなくては.
- **A listed word that is not common gives way to a form of a common one, if it is a suffix, a prefix, an adverb or of an old class, or a verb in a spelling that is
  not its own** (`givesWayToForm`): 降って くだって, 正しく まさしく, 愛し はし, 並べて なべて, 越え ごえ, 若く しく for 如く. 下って is くだって either way.
- **A noun stays, and so does a verb in its own spelling.** With every rare entry giving way, which was tried on all 87,756 spellings with kana and kanji of the
  dictionary, 千切り せんぎり became ちぎり, 陥れる おちいれる, 供する ともする, 放っとく はなっとく and 役立たず やくだたず. By hand 弾き is ひき, not はじき, and 弾ける ひける,
  which it is in 18 of 19 places of Tatoeba. 辛く stays つらく: からく won 3 places and lost 3.
- **Where the rare word is meant after all it keeps its reading** (`readingOfRareWordHere`): a suffix right behind a noun, 山越え, 予約済み, 30％超え and しょうゆ漬け,
  出ず before る, 弾き before 返す and 落とす, and 難し behind a verb, まぬがれ難し. In 難しすぎる it is むずかし.
- **脱出せざるをえない** has だっしゅつ. No verb in す has せざる.
- **The marks of saved words know 指示した too.** Where the furigana is hidden a saved 指し示す was marked on it. A saved 脱出 is marked on 脱出すべき now, and was
  not, shown or hidden.

Measured by the spellings that change, 1,820 of 87,756, and the 5,878 sentences and lines of Tatoeba and the books that have one: the furigana changed in 778 places of
Tatoeba and 744 of the books, most of all 方がよい 136, 打ち 111, 難し 64, 正しく 83, 降って 63, 並べて 50, いい天気 43, 弾き and 弾ける 42, 越え 30 and 愛し 30. Of 1,000 other lines
one changed, 目をつむって, which had めをつぶ. Of the 2,000 most frequent spellings of the books 15 have another reading, 打ち, 越え, 愛し, 避け, 建て, 降って, 並べて, 正しく, 伝い,
止し, 難し, 出づ, 済み, 超え and 江に, and each is the usual one now.

**Accepted, by name:** 正しく is ただしく where old prose means まさしく, 正しく妻の声, 10 of 44 places in the books. So are 山を降って ふって (2), 甘く あまく for うまく (2), ひよどり越え こえ (4) and
others behind a noun in kana, いちご尽くし and へい伝い, 湾を出ず でず (2), and 弾ける ひける for what bursts, 花火, バブル and 笑顔 (1). Where the furigana is hidden a saved word
that gave way, 正しく まさしく or 越え ごえ, is still marked on the common one.

### Two words of one spelling

2027-01-01, JTN-294. 雨が降り had お over 降, as バスを降り has, 大学に通って とお, 金の指輪 かね and 煙草を止めた と. The dictionary has both words, and only what stands around tells
which is meant. `reading-in-place.ts` has rules for 31 kanji: the reading that was given too rarely, and the places where it is right. The page and a tap ask the same rules, and no rule looks further back
than 12 characters, so that a tap in the middle of a word still sees them, nor over the end of a sentence.

Counted on 20,035 lines with one of the kanji or counts of this and the next section, from Tatoeba, books and novels about old China, and 2,000 others. With names off 647 places of Tatoeba go from wrong to
right by its index and 25 from right to wrong; of the 25 most are the index's own fault, 年に３５週間 とし, 法律の下 した and 一行おきに いっこう. With names on it is 645 and 25.

- **A verb goes by its object or its place**: 開く by 窓を and 視界が, 降る by rain and snow, 通う by 学校に, 止める やめる by 仕事を, 退ける by 要求を, 被る by 損害を. 開けば is ひらけば, 車から降りた おりた
  also in the rain, and what another does, 涙が流れるのを止められない, is とめる.
- **行った is おこなった behind what is done**, 実験を行った, which is a noun of two kanji or in katakana, and not behind what is walked along, 国境を, 海岸を and 駅前を, nor 見学に行った.
- **金 is きん before what is made of gold** and beside another metal, but not 金がとれる, **表 ひょう** where it has rows or shows something, **空 から** of what holds something, **風 ふう** behind 変な and という, **床 とこ** where
  somebody goes to bed, and not 床にはいろいろ or 床から出た釘, **種 しゅ** behind ある and 同じ, **額 がく** behind what is paid, **値 ね** where it rises or is asked, but あたい of what is measured, 血糖の値.
- **辛い is からい only where something to eat is near**, or in 辛いもの and 辛いのが好き, and else つらい. 見るのは辛いものがある is つらい. 辛いから気をつけて is からい and 辛くも からくも.
- **大 is だい and 御 ご before two kanji**, 大論争 and 御意見, but for the words that are Japanese, 大廊下 and 御提灯, of which there is a list: the dictionary does not tell which they are.

**Accepted, by name:** 腐るのを止める, to keep it from going bad, is やめる now, and so is 口論するのを止めた, where somebody else may have stopped them. 彼女が外国に行くのは止められない and 喧嘩を止めようとした can be either, and had とめる. あなたの値が下がりますよ,
somebody's worth, is ね and was あたい, and 打側みて is がわ, where 側む is meant.

A second reader took 200 of the changed places blind, each with both readings in an order by chance: 179 for the new one, 6 for the one before, 11 for either and 4 for neither. They then looked for sentences that the rules
had not met, 道の端に退いた, 生まれた年に三人 and 湿った風に, and the rules were narrowed until those had the reading of before again. What is still wrong of them: 雪 and a verb far behind it, a word that is not in a
list, as 御帳 and food in katakana, and 教えられる側から見る, where a tap answers そばから as it did.

**Left, and worse than before:** 気をつけて。辛いよ, 甲州葉の辛い煙草 and 辛いやつを一つ as つら; 煙が床から出る and 水が床から出なかった as とこ, which is right of who gets up; 一歩先を行った研究 as おこな; 劉表の側に,
where 表 is the end of a name, as がわ; 先手に加わるのをお止めなされた as や; and 十分とかかわりを持つ as じゅっぷん.

**Left:** 後 behind a noun, 手術後 and 彼は後に, 金をくれ, 額 at the head of a sentence, もう若くはない, which a tap takes for もしくは as before, and a verb whose object is further in front than 12 characters.

### Counts that a rarer word takes

2027-01-01, JTN-294. A count in kanji can be spelled as a word is, and the word won: 二十年 はたとせ, 百歳 ひゃくねん, 三十日 みそか, 五十日 いそか, 五分待つ ごぶ and 五月一日 いちにち. `countInPlace` has
what stands around the count, for the page and for a tap.

- **二十年, 四十日 and 百歳 are always counted.** はたとせ and ひゃくねん are in no text here but in verses, and しとか is a place. 五十日 is いそか nowhere, and ごとび only before 渋滞, 混む or 支払. 三十日 is
  さんじゅうにち but for 大三十日. A tap does not answer with the rarer word either, and a tap on 五十日 answers 五十, as on 六十日.
- **五分 is minutes** where one waits, is late, walks or needs them, behind an hour or 歩いて, and before seconds. 十分 is so too, but 十分休んだ, もう十分待った, 十分早い and 歩いて十分だ are "enough". It is none before の and a
  number, 三分の一, in 五分咲き, nor behind 割, 度, 寸, 尺, 厘 and 両.
- **一日 is ついたち behind a month**, 五月一日 and 先月一日, but not 今月一日も休まない. **一月 is いちがつ** in a date, behind a year and beside another month, and ひとつき in 一月ほど, 一月前 and 来て一月になる.
- **午後一時** is no longer 午後一 ごごいち and 時. **一時に** is いちじに behind 午後 and where something begins, and else いちどきに, which it is nearly always in the books.
- **一行 is いちぎょう** where it is written or read, and いっこう in 最後の一行が着く, and **一間 ひとま** behind 畳 and 畳半.
- **四 and 七 before 十分 are よん and なな**, 四十分 よんじゅっぷん, and し and しち only before another digit, 四五分.
- **日 by itself behind a number is にち** and 日間 にちかん, where 四十日 had ひ.

Together with the section above the page is read wrong in about 1.5 of 1,000 words with kanji of Tatoeba, where it was 3.3: 24,000 sentences at random, 81,930 such words, 482 that differ from the index, where it was 615,
and about 120 real faults among them, each read. What is left most often is a word that takes the kana in front of it along, この間|違い あいだちがい, て形|を けい, と金|が きん and その気|の毒 けのどく, and then 止める, 種, 町中 and 綿.

**Accepted, by name:** 一月も二月も has に over 二月, 三十日 is みそか nowhere, and 一日 alone stays いちにち, also where a diary means the first. 五分だ alone, 五分の, and 五分で without 終わる, 済む, 食べる, 作る, 着く or the like stay ごぶ.

### 方 is ほう where a side is meant

方 alone had かた over it everywhere, and it was the word most often wrong in Tatoeba, in 397 places (JTN-294). Nothing in the dictionary tells ほう from かた: both are N5
and own the kanji. What stands around it does, and it takes both sides (`hou-or-kata.ts`), counted on the 778 places where the index of Tatoeba has one of them:

| in front                           | behind         | ほう | かた |
| ---------------------------------- | -------------- | ---: | ---: |
| の                                 | が, に, へ, を |  285 |   10 |
| た, ない, the plain form of a verb | が             |  236 |    2 |
| the stem of a verb, 弾き方         | anything       |    2 |   68 |
| という, たい                       | anything       |    2 |   15 |

- **Behind の it is ほう, but not behind a person the rule names**, 担当の方, カナダの方ですか, 初心者の方, お忘れの方, nor before what is said of one, 方がお見えになる. A direction or a comparison
  makes it ほう there too, 先生の方を見た, 日本の方が大きい, and nothing does behind 多くの and すべての. こちらの方は is a person, こちらの方が安い is not.
- **Behind a verb it is ほう before が, に and へ**, and where somebody looks or goes there, 音の来る方を見た. Not where somebody does something, 方が教えてくれた, 方に手紙を書く, nor behind what is
  said politely, 障害のある方に. 方が多い alone is no comparison, 悩んでいる方が多い, nor is a heading a direction, もっと知りたい方へ.
- **Behind an adjective** it is ほう before が and へ, or where it measures, 値段の高い方です. 詳しい方に and 楽しい方です are persons. In い the verbs are named, 笑い方.
- **その方 and この方** are listed with both readings, そのかた first. They are そのほう before が, へ, から and より, and not in その方が亡くなった. あの方 is always a person, and そういう方 and
  あなたのような方 are but for そういう方がいい.
- **A tap has 15 characters in front**, so the page looks no further back.

Of the 778 places 383 were won and 16 lost. By reading, most of the 16 are ほう and the index is wrong, 審判の方を睨む. On the pages of Tatoeba and the books 736 and 2,137 places are ほう now, and 593 and 1,240 stay かた.
Read one by one, 4 of those in Tatoeba are wrong. In 1,000 lines without 方 nothing changed but the １ of one, which depends on how the run is split.

Two readers who did not know the answers judged it as well. Of 100 places in modern books no rule was made on, 68 are ほう now and all are right; of the 32 that stay かた 7 are
ほう, 殺した方は, and 3 can be either. Of 200 sentences written for it, 60 of them
notices, web pages and mails, 193 were right before the last cases were added, where かた alone is right in 94.

**What the first rules got wrong:** they took ほう behind every の but a few named persons, and read 16 of the 45 かた in those notices as ほう. The 778 places did not show it, since the index marks few
of them, and neither Tatoeba nor the books have such text. Count on the kind of text a rule can break, not only on the kind it mends.

**Accepted, by name:** it stays かた behind a plain verb before は, で and です, where either can be meant, 死ぬ方は and 役に立つ方です, and in 若い方です, 整った方で and 大勢の方が楽しい.
最初の方でした, 私を遣わされた方が and こちらの方が、今度来る三浦先生です, persons, are ほう, and so are persons behind た and ている before が, 本を書いた方が話した, 足の悪い方に and 受付の方に.
かた stays in 赤い方を押す, 実家の方へ, こっちの方ですか, 好きな方にする and 食べる方が多い. 彼は彼女の方に歩み寄った is ほう now.

Mended with it: 難しめ and 難しけりゃ, よく漬け、 つけ, and 弾きかえた ひき. けりゃ is undone behind し only and しめ behind few words: 行けりゃ and 怠けりゃ are verbs, and so are 卑しめ and 辱しめ.

### 狭すぎる, 言わざる and 行っちゃった are forms

No rule undid ～すぎる behind an adjective, nor ～ざる, so the lone kanji was read: 狭 さ, 暑 しょ, 言 げん, 断 だん (JTN-294). ～ちゃう had rules, but they came to 行って as a form in う only, and
行っちゃった was 行う. ～ちゃ, ～ちゃえ and ～ちまう had none.

In the 6,822 lines of Tatoeba and the books with such an ending 178 places changed before すぎる, 191 before ざる and 191 before ちゃ and ちま. A reader who did not know the answers judged 100 of them: of
70 that changed 68 are right, and the other two, 入らざる and 行欲せざる, were wrong before. Of 200 sentences written for it, a quarter of them notices, web pages and mails, 153 were right and 196 are,
and none was lost. Many had no reading at all before, 思わざる and 聞いちゃ. In the whole of Bocchan 77 taps change, all better but the four on 入らざる.

- **高すぎる is an entry** and is found as one word, and 狭すぎる is now too, so a tap on its すぎる answers 狭い. 難しすぎる stays two, 難し and すぎる.
- **不安すぎる is 不安 and すぎる.** 安すぎる is no word inside a listed compound, for a tap, a mark and the furigana, common or not, 意味深すぎる. A first version took 安い out of it, and of 1,000 such
  adjectives 135 had another answer, nearly all wrong. None of the sentences that were counted had one: try a rule on the whole class of words that it can touch.
- **Left out by name** are words with a rare adjective beside them, 面倒い, 微妙い, 夏い, those that are mostly な-adjectives, 上手, 意地悪 and 気軽, and 難, which is mostly にくい.
- **過ぎる keeps its own reading** behind 狭, and 通過ぎる is not the noun 通い.
- **笑わざるを得ない** is 笑わ and the phrase ざるを得ない, also for a mark. A saved 笑う is not marked there, as before.
- **～ちゃ alone** needs a kanji in front, and a whole stem where nothing but て was lost: 光ちゃん is no 光る. Before ん it is ちゃん and ちゃんと.

**Accepted, by name:** 入らざる, いらざる, is はいらざる and was いり. 辛すぎて is からすぎて, also where it is つらい. 変っちゃ変だ is かわっちゃ, and 朝寝ちゃんとした has ね over 寝.
A tap on 大変っちゃ大変だ can answer 変わる, on 相手強すぎる 手強い and on 辛いちゃぶ台 つらい.

**見すぎる, 来すぎる, 着すぎる, 似すぎる, 煮すぎる and 居すぎる** have a rule of their own (`VERB_OF_ONE_KANJI`), as 食べすぎる, 寝すぎる and 出すぎる are entries and these are not. 見すぎた was 見す めす and 来すぎた 来す きたす, and 来過ぎた らい. In the 3,400 lines of Tatoeba and two
sets of books with すぎ 9 places change on the page and 13 taps, all to the verb. The rule is for kanji only: きすぎ in kana is mostly the end of 効きすぎ and はたらきすぎ, and with it six taps in these lines were 来る. 激しすぎる stays げき, three places.
**Accepted:** a tap on 見 in 伏見過ぎて, where 伏見 is a name only, and in 盗み見過ぎた answers 見る, as does 居 in 土居過ぎる; the first kanji still answers the name. 支障を来すぎりぎり is cut behind 来すぎ.

### A counter behind a number is read as one, 三軒 けん

With counters off a count that is no word is shown in two parts, and only the counters whose every count was checked had a reading for that: 何本 なん and ほん. The others had the word that the
kanji is alone, 六杯 さかずき, 三軒 のき, 二羽 はね, ２頭 あたま, and 何 before them なに (JTN-294). 37 more have their reading now (`BY_ITSELF` in `counts.ts`), chosen by reading every place of them in Tatoeba
and the books. No count of theirs was put together, as none was checked: 三軒 was さん and けん. For 13 of them that is mended, in the next section.

- **何 is なん and 数 すう** before most of them and before 便, 曲, 箱, 段, 泊 and others whose usual reading is right anyway. 何 stays なに in 何色, 何国, 何語, 何町 and 何等, before a longer word, 何位牌, and before
  what is no counter there, 何足りない, 何話した, 何首突っ込んでるの (`NO_COUNTER_BUT`).
- **The 一 of a word is no number**, 世界一足が速い, 万一話がこじれたら and 安全第一床に注意, nor is one in another line, cell or note, 二<br>話は. PS5等 is など.
- **社 behind a letter or katakana** is しゃ, Ａ社 and ボーイング社.
- **Not** 五分の一位, 五万位 くらい, 幾条 いくすじ, 統一等 and 三石, where 三百石 is こく.
- **Left out** are 輪, 刀 and 夫, which mostly stand in names there, お三輪 and 三刀屋, 家, which is いえ today, and 対, which is たい in ３対１.

In the 26,306 lines with such a kanji behind a number 1,076 places changed, 243 of them in Tatoeba. A reader who did not know the answers judged 100 places: of 70 that changed 69 are right
and one is not, 二十五位であった for about 25 years. That was before the rules of the review. Of 200 sentences written for it, a quarter of them notices, web pages and mails, 168 were right and 188
are, and none was lost. Neither had what a review then found, 世界一足が速い, 何足りない and a number in the line above: the rules above are of it. A tap answers the same but for 国 and 型, which have no
entry read so, and as before says すう for 数 in 数足りない and 一足 in 世界一足が速い.

**Accepted, by name:** 九頭の人 and 九首の雄 are とう and しゅ. 位 is い also where it is about so many, 二十五位 and 体重は60位. Behind a name in 一 or 二 and behind a label it is a counter, 健二話がある, 問2音を聞いて. And
何 is なん before a noun without its particle, 何話聞いてないの and 何羽伸ばしてるの. 何巻いりますか is なに, as if it were 巻く.

### 三軒 is さんげん, one reading over the whole count

2027-01-01, JTN-294. 軒, 杯, 足, 羽, 頭, 体, 種, 巻, 社, 脚, 首, 戸 and 畳 are counted as 本 and 匹 are (`COUNTERS`): さんげん, ろっぱい, じゅっとう, さんじゅっしゃ and じゅうよじょう. They are those of the 37 whose sound
changes, that the texts have most and whose rows in `counter_readings` are right from 1 to 10. Three rows are not as people say it, 三軒 さんけん, 三足 さんそく and 三羽 さんわ: さんげん, さんぞく and さんば are set
by hand (`THREE`), and with them 千軒 せんげん and 一万足 いちまんぞく. Each was read with 24 numbers up to 10,000.

- **何 changes the sound behind it too**: 何本 is なん and ぼん, 何匹 なん and びき, 何軒 なん and げん. They were ほん, ひき and けん. 何羽 is なんわ. 何 and its counter stay two readings, and a tap on 本 has ほん.
- **A tap answers the whole count**, 三軒 as 軒 with さんげん, where it had 三 or 軒 alone. In 五六軒 it still has 軒.
- **No count:** 世界一足が速い, 安全第一頭に, 再三足を運ぶ, 何足りないの, 二十足らず, あと５足りない, 二巻きする, 三種目 しゅもく, and 二戸 to 九戸 in kanji, most of them places, so 戸 stays こ behind them.
- **A rare word gives way where the number is in digits**, ８頭 はっとう, ８巻 はっかん and ４足 よんそく. In kanji it stays, 八頭 はちがしら, 八巻 はちまち, 六体 りくたい, 四足 しそく and 七種 ななくさ.

In 1,158 lines of Tatoeba and the books with such a count or 何 another reading stands in 258 places, and in about as many the two parts are one, as in 二軒. Three are worse: 二頭陀 and 一三〇社稷 in Chinese verse, and 七戸町, which was
しち and is なな. Of 180 sentences that a reader wrote who had not seen the code 121 were right before and 174 are, none lost.

**Left out**, as the table has no rows or wrong ones: 間 さんげん, 町, 国, 丈, 石 and 品, where 三品 is みしな too. 語, 位, 話, 問 and 条 never change their sound, and read the same in two parts. 等 is など behind a label, PS5等.

**Accepted:** じゅっ and not じっ, as in the other counters. 数杯 and 何十軒 stay すう and はい, なんじゅう and けん. A compound that is not common is cut behind the number,
五頭蓋骨, 二首輪 and 三羽目板, and so is a name in 一 to 三 without its particle, 健一足が速い, as in 健一本. Where a word in kana follows without a particle and looks like 足りる or 足す, the count is lost on the page,
三足しっかり, 三足しまった and 三足らしい; 三巻ください and 三巻くれた have the verb 巻く, as before.

### A lone kanji is the word it is the usual spelling of

本 had もと over it and answered もと on a tap, 字 あざ, 詩 うた, 門 と, 案 つくえ (JTN-190). A tap on 僕 answered
しもべ, 件 くだん, 席 むしろ, 気 ぎ and 鉄 くろがね, which the furigana had right, and 彼 before a comma あれ. A
kanji with no other kanji beside it was read kun, and on a tap that outweighed even whether the word is common.

Kun is still the first guess. It gives way to a word read on where that word **owns** the kanji: it
is common, this is a common spelling of it and its headword, and it is no suffix. 本 is the headword of ほん, and
もと is mostly 元. Then:

1. **No kun word owns it too**: the on word is meant. 詩 し, 門 もん, 円 えん, 案 あん, 軍 ぐん, 各 かく, 歳 さい.
2. **A kun word owns it too**: the on word is meant only if its JLPT level is the easier, step by step, and it is not
   first an affix or a counter. 字 じ N4 before あざ N1, 文 ぶん before ふみ, 市 し before いち, 面 めん before つら. But
   心 こころ, 角 かど and 音 おと stay, and 金 かね and 札 ふだ, which are equal. 毎 stays ごと, 5分毎に, and not the prefix まい.
3. A suffix never wins: 街 is まち and not がい, 勢 いきおい and not ぜい, 問 とい and not もん.

Among what is left the order is that of "The furigana of a noun is first the usual word", so 眼 stays め, and
空 is そら and 床 ゆか. It is one function, `wordOfLoneKanji` in `usage.ts`, for the furigana and the tap.

**A tap puts that word first and leaves the rest in the old order**, also at the end of a sentence, before a digit
or a letter, for the first word of a paragraph and for a drag. A tap knows what the furigana does not, and it
shows both words, so it has five exceptions:

- **A suffix needs a noun in front**, mostly in kanji or katakana: 氏 is し in ブラウン氏は. 的 is まと in この的を.
- **A suffix that has one stays first**: 共 is ども in バカ共が, 人 じん in ウクライナ人。 and 街 がい in 5番街。 It costs
  三人共 とも and 港街。 まち, which stay as they were.
- **A counter needs a number in front**: 歳 is さい in ７歳, and とし in いい歳.
- **A rare word stays before a common one that is mostly spelled otherwise**: 骸 is むくろ and not から, 蛤 はまぐり and not かえる.
- **Two words that both own the kanji on one level keep their order**: 綿 is めん in 綿100%, 額 がく in その額、 and 札 さつ before a
  stop. Before kana they are わた, ひたい and ふだ, as before.

Before another kanji a tap was left as it was, until JTN-247: see "A kanji alone before another kanji".

#### Measured

What can change was found first. All 12,604 kanji of the dictionary were resolved and tapped before and after, in every setting that
the code tells apart: before kana, before a stop and before a kanji, behind a stop, katakana and a digit. 29 have a new
reading and 168 a new first entry. No span moved, so a tap on any other character is as it was. A sample of 126 whole
sentences, tapped at every character, agrees.

| population, by the index of Tatoeba                                |   size | before |  after |   won | lost |
| ------------------------------------------------------------------ | -----: | -----: | -----: | ----: | ---: |
| furigana, 2,000 sentences, by word                                 |  6,595 |  6,440 |  6,475 |    35 |    0 |
| the same, 2,000 others                                             |  6,550 |  6,387 |  6,434 |    48 |    1 |
| taps in the first, right entry first                               | 33,484 | 27,861 | 27,950 |    89 |    0 |
| in the second                                                      | 33,466 | 27,651 | 27,722 |    73 |    2 |
| furigana over the 29 kanji, all indexed sentences                  |  3,432 |    211 |  3,196 | 3,006 |   21 |
| taps on the 168, at most 600 places a kanji, all indexed sentences |  9,380 |  2,902 |  7,318 | 4,455 |   39 |

| population                                         |   size | changed |
| -------------------------------------------------- | -----: | ------: |
| surfaces of `test/corpus/bocchan.txt`              | 67,299 |      20 |
| furigana on its pages                              |  7,783 |      52 |
| its taps                                           | 37,411 |     145 |
| furigana on 400,000 characters of the Aozora works | 78,157 |     652 |

No surface gains or loses a reading. `yarn check:tap-consistency`: 98.2%, 111 pairs, as before. `yarn sweep:render`:
26 of 100 chunks changed. Of the 722 kanji that are spelled for two words or more, one of them common, a tap before kana and
the furigana differed on 138 and differ on 31, and before a stop on 107 and 22.

#### Accepted, by name

The 29 readings: 本, 歳, 詩, 円, 市, 文, 門, 案, 軍, 面, 字, 一, 真, 酸, 財, 素, 略, 各, 管, 京, 単, 総, 猟, 壕, 把, 宗, 途, 願 and 球.
All were read, and the losses are:

- **球 is きゅう, and no longer たま**: 12 lost, 3 won, in the furigana and on a tap. いい球を投げる is wrong now. The one ordinary
  word that loses more than it wins. たま is 玉 first, as まる is 丸 before 円, and both levels are N3: no evidence
  tells 球 from 円.
- **歳 is さい also where it is とし**: 6 lost, 377 won, もう歳には勝てません. The furigana only. A tap has とし there.
- **市 is し, also for a market**: 2 lost, 146 won, 市が立つ. **文 is ぶん, also for a letter**: 1 lost, 78 won.
- **面 is めん and no longer つら**: 47 won in Tatoeba. In Bocchan all 8 places are つら, 面の皮, 面でも洗って, and are wrong now.
- **願 is がん and no longer ねがい.** An earlier rule was rejected for this. But alone it is がん, 願をかける, and ねがい is
  written 願い, a longer word that is as it was. It is in none of the sentences.
- **途 is と and no longer みち**: 帰国の途につく. Old prose means みち, 他に途がない: all 9 places in the Aozora sample are lost.
- **宗 is しゅう and no longer むね**: in old prose it is mostly the end or the front of a name, 吉宗 and 宗治, and
  about 25 of 35 places in the Aozora sample were right.
- **一 is いち, also where old prose has ひと**: 一ツ, 一ト言 and 一舟, about 30 of 152 there. 一ルーブリ, 一マイル and 新一郎 are won.
- **各 is かく also for 各〻 おのおの**, 11 of 21 there. **素 is す also for もと**, カレーの素. **管 is かん also for くだ**, and
  **京 is きょう also for みやこ**.

Taps alone, where the furigana had the new reading before:

- **空 is そら, also for から**: 6 lost, 168 won. **床 is ゆか, also for とこ**: 5 lost, 91 won, and all 7 places in Bocchan. The furigana has accepted
  both. The tap kept から and とこ until now.
- **陽 is よう and no longer ひ**, 陽が沈む: 4 lost, none won. The index files them under 日, so they are not in the 39. An
  ordinary word, and a pure loss.
- **里 is り and no longer さと**, 熊が里に下りる. The two indexed places are 100里 and 99里, so the counts show only wins, but alone
  it is さと.
- **術 is じゅつ, also for すべ**, 生きる術: 2 lost, 1 won, and the sentences without an index lose more.
  These three have the shape of 敵 かたき, 席 むしろ and 気 ぎ, which are won: the older word is not marked common.
- **画 is かく and no longer え**: 3 lost. In Tatoeba the index means が, and in Bocchan it is え, ターナーの画, 3 places.
- **銭 is せん, also for ぜに**, おれの銭で: 3 of 6 in Bocchan. **斑 is むら and no longer まだら**, and **群 is ぐん and no longer むら** where
  mostly むれ is meant.
- **主 is ぬし and no longer あるじ**, この屋敷の主, and **理 is り and no longer ことわり**, 世の理.
- **着 is ちゃく behind a noun, also for ぎ**: トレーニング着 is wrong now, シカゴ着 and 七時着 are won.
- **Before a stop only**: 度 is たび, 節 ふし, 仏 ほとけ (日、英、仏、独), 元 もと (50元。), 印 しるし, 実 み (名より実。), and 山 やま and 船 ふね also in エベレスト山。 and スペイン船。, where they
  were ど, せつ, ふつ, げん, いん, じつ, さん and せん. Before kana they had the new reading already.
- One lost each: 件 くだん (150 won), 性 さが (10), 逆 さか (12), 兵 つわもの (4), 類 たぐい (24) and 面 おもて (46). 元 also lost 2 for another
  entry that is read もと.

方 was not mended here, see "方 is ほう where a side is meant".
No more tells 札 さつ, 度 ど, 値 ね and 側 がわ from ふだ, たび, あたい and そば. After a number 時, 年, 人 and 日 are じ, ねん, にん and にち, which counters shown mend and a
lone kanji cannot. 的 has てき over it, also for まと. 骸, 蛤 and 肆 have から, かえる and し over them.

#### Rejected

Counted on every indexed place of a lone kanji, 88,614, resolved without its sentence. The rule gets 85,129 right, where it was 82,226, with
2,924 won and 21 lost:

- **Without the level**: 84,843. 文, 市, 字, 一 and 面 stay wrong.
- **The level by twos**, as for verbs: 85,081. 面 stays つら.
- **A suffix may win too**: 85,047, with 105 lost. 街 becomes がい, 勢 ぜい and 問 もん. These, and 取 とり, were the reason
  to reject an earlier rule, and all but 願 stay as they were.
- **An affix may win on its level**: the same number, but 毎 becomes まい and 未 み.
- **The owner first, whatever is read kun**: 61,399. 人 becomes にん, 年 ねん and 心 しん.
- **様 よう for さま**: it wins 16 and loses 6, but it is first a suffix, and in 21 more places behind a kanji it is さま.
- **The furigana's word first on every tap.** 的 loses 33 for 1, and 肆, 骸 and 終 go to words that are spelled otherwise.

### ～ず / ～ずに deinflection

The rule table had ～ない in every conjugation class but not its written
counterpart ～ず, which is everywhere in prose. Tapping 止 in 一度も止まらずに
returned nothing at all and the popup fell back to JMnedict given names.

Measured: 15 of 11,256 taps change — 9 better (抜かさずに → 抜かす where the tap
gave 笠, 図, 荷 or nothing; もせずに → 燃やす over the whole form), 3 lateral, 3
worse (でまず reaching the rare 出丸/でまる instead of 先ず). Commit `8be8d03`.

### i-adjective ～そう

Added `{ from: "そう", to: "い", typeIn: ADJ }`, so 恥ずかしそう resolves
恥ずかしい instead of stopping at the noun 恥/はじ. Also 涼しそう, 旨そう, 強そう.

**Known cost, accepted:** だったそう resolves 脱退/だったい, because だったい is a
real kana reading and nothing checks the result is really an adjective (5 taps).
嬉しそう stops showing the dedicated but uncommon JMdict entry 嬉しそう
"glad-looking" and shows 嬉しい with an "appearance" reason instead (8 taps) —
arguably better for a learner. Net over the corpus: 10 clearly better, 8
arguable, 5 worse. Commit `d7b84f0`.

### A substituted match says what the page wrote

When a kana spelling or a particle swap wins, the entry shown carries a
different spelling from the text — 役には立たない headed by 役にも立たない — and
neither carries a deinflection reason, because a respelling is not an
inflection. The popup now shows a second chip beside the headword, `written
役には立たない`, whenever the tapped surface is none of the entry's own spellings
and no deinflection explains it (`pageSpellingNote` in `lib/entry-surface.ts`).
An inflected match keeps only its reason chip; repeating the surface there
would be noise.

### A span may not start inside a word

Kana straight after a kanji is usually that kanji's okurigana, not the start of
a new word, so a candidate beginning there is cutting a word in half: 死ぬまで
answered as ぬま, 消えぬ as えぬ, 白くって as くって, 云うから as うから,
囃したから as たから. The scorer had it backwards —
`tapCandidateStartsAtKanaRunStart` paid such a start +120 for looking like a
word boundary.

Looking like one is not enough to separate okurigana from a real particle after
a kanji (手 に), so the kanji run and the kana after it are looked up together
and the position only closes when they spell an **inflecting** word that
exists: 死ぬ (v5n), 消える (v1), 白い (adj-i). 手に resolves to nothing that
inflects, so に stays open. `findOkuriganaStarts` in `lookup.ts`, one batched
lookup per tap.

Three things this took, each measured:

- **Close the whole proved tail, not only its first kana.** 囃した covers し and
  た, so たから cannot start; から can. First-kana-only left 96 of the 158
  overlaps untouched.
- **Bound the tail by one inflection step.** 倒して is 倒す in its te-form, but
  倒してや reaches 倒す as well and would close や, handing the tap the
  straddling してやった. Chains through an auxiliary are a second word. Without
  the bound, 込んでい proves itself and closes the い that starts いい加減.
- **Refuse such a span outright rather than scoring it down.** A −140 penalty
  was not enough: the walk stops at the first span two characters longer than
  the best (`lengthDiff >= 2`), so してやった kept winning at 220 against
  やった's 340 because the walk never reached length 3. A span that begins
  inside a word is not a worse answer, it is not an answer.

Measured: 62 of the 158 overlapping disagreements had exactly one side starting
this way and never both, so the signal is clean. The gate moves 97.3% → 97.9%,
176 disagreeing pairs → 129. Over the corpus 352 taps change across 136
distinct transitions, all read: たから→から (50), ないか→から (22), いと→と
(17), ったって→って, たよう→ように, いながら→云い, きじゃけれ→好き,
しかねる→決し, せば→廃せば, ようか→尋ねよう.

**Accepted regressions**, all read in that diff and kept:

- 来たまえ → まえ (2 taps). 来た is a real inflected verb, so たまえ — the
  auxiliary 給え, correct here — starts inside it. An exemption would have to
  fire on exactly the forms this rule exists to catch.
- 居やがる → がる, 出来そうもない → もない, 同じような → な (5 taps between
  them). The auxiliary starts one kana early in each.
- Three taps now answer nothing — つきゃあがった, 睨めっくら, 卸しゃ — where
  every span containing them began inside a word. They get the empty-state
  message rather than a junk word, which is the honest answer.

### ～とく / ～どく, the spoken contraction of ～ておく

置いとくからだよ reached nothing as a word — 置い has no path to 置く — so the
furigana and the tap both fell through to JMnedict and offered the surname おき.
The contraction is rewritten to the te-form and the existing rules finish the
job: 置いとく → 置いて → 置く.

Two guards, both from measured failures:

- **The te-stem kana is part of the pattern** (いとく, っとく, んどく), not left to a
  stem-length floor. A bare ～とく also matches the _output_ of the masu-stem
  rules, which turned のとき into 乗る and 行くとき into 行い. The ichidan form
  sits straight on the stem (見とく, 食べとく). Three flags do three jobs:
  `typeIn: RAW` fires the rule only on the untouched surface, so it cannot
  chain off the masu-stem rules' output; `typeOut: V1` types what it produces,
  so only the ichidan chain continues from it; `minStem` stops it stripping the
  contraction off nothing.

  **Its imperative needed the same treatment, and the order matters.** The
  godan stems spell theirs out (いとけ, っとけ, んどけ) but the bare ichidan one
  was missing, so やめとけ was not a word at all, `segmentRun` read it as
  やめ + とけ — both real tokens — and a bookmarked 解ける lit up on the second
  half. The bare rule has to sit BELOW the godan ones: the first rule to reach
  a word owns its type, so placed above them it typed 置いとけ as ichidan and
  置いて never finished the journey to 置く. That regression passed every gate
  — the corpus has no とけ, so the tap sweep cannot see any of this — and was
  caught only by reading 置いとけ, やっとけ and 待っとけ by hand. They are now
  assertions in `deinflect.te-oku.test.ts`.

  **The price, accepted and pinned as case 42.** Making やめとけ a word also
  makes はやめとけ one — 早める contracted — and `segmentRun` maximises the
  square of each token's length, so one 5-character token (25) beats
  は + やめとけ (1 + 16) and the particle is swallowed. Nothing in the kana
  distinguishes the two. A tap is protected, because a reading that needs no
  guess wins first; the highlighter has no such guard, so a bookmarked 早める
  paints a box across the は. That is narrower than what it replaces — 解ける
  and 溶ける are commoner words than 早める, and both were painting on every
  ～とけ in the book.

- **A reading that needs no guess wins.** 書いとく is an entry of its own, and
  undoing the contraction reaches かいて → 買い手, the commoner of the two. The
  lookup already defers particle swaps to a literal reading; the contraction
  joins them.

Four corpus taps change, all of them 飼っとく reaching 飼う where the tap
previously found nothing or 解く. Gate unmoved at 97.9% / 129.

### A number spelled in kanji is never a name

JMdict carries the short numbers — 四十 is よんじゅう, 十三 is じゅうさん — and stops
well before prose does. 四十三 and 五十八 are in no dictionary, and both are real
given names in JMnedict, so a sentence counting someone's age was furigana'd
よそぞう and a tap on it offered Shitomi and Yosozou.

A kanji run written **only** in numerals is refused a name reading, in the
furigana pass and in `lookupExactName`, and the number is composed from its
parts instead (`numerals.ts`). Composition only runs where no dictionary entry
exists, so 四十 and 十三 keep the readings they already had. The sound changes
are the reason it cannot be done digit by digit: 三百 is さんびゃく, 六百 is
ろっぴゃく, 八千 is はっせん.

Measured over every kanji-initial corpus substring up to 8 characters (67,299
surfaces): 二十三 はたぞう→にじゅうさん and 六百 むお→ろっぴゃく are corrected, 五万,
十五万 and 二十五万 gain readings they had none for, and 五六 いつむ, 六七 むな,
十三四 とみよ lose name readings that were wrong anyway. 五十嵐 carries a
non-numeral, so this rule leaves it alone — it read いかざき until the name
reading counts below made it いがらし.

**Accepted regressions.** 一二三 no longer offers ひふみ, and 三四 loses さんし —
which was right for "three or four" — with nothing composed in its place, since
a bare run of digits with no power is not a number this reads. Two surfaces
against five corrected.

### ～ちゃう / ～じゃう and ～なさい

喋っちゃいなさいって came back as fragments — っち, ちゃい — because neither piece
existed: no ～ちゃう rule and no ～なさい rule. Both are now in, and both are
spelled out per stem rather than left to chain.

**～ちゃう** is ～てしまう, handled like ～とく. The rules carry
`NOT_MASU_STEM`, because with `typeIn: ANY` the masu-stem rule turns 云っちゃい
into 云っちゃう and then 言う, swallowing the いけない of 云っちゃいけない — which
is ～てはいけない, a different contraction. That mask also blocks the chain to
～ちゃった, so the past, te-form and ～なさい combinations are listed explicitly.
Zero corpus taps change: Bocchan is 1906 and has no ～ちゃう at all, so the gate
can only show this costs nothing. 喋っちゃった→喋る and 読んじゃった→読む are
checked directly instead.

**～なさい** is the polite imperative on the masu-stem, one rule per godan row
plus ichidan, する and くる. 45 corpus taps change: お使いなさい, お出しなさい,
お持ちなさいます, お上がりなさい and お買いなさい all resolve as one phrase where
the tap previously split them. Gate 97.9% → 98.0%, 129 pairs → 128.

**Accepted regression: ご覧なさい → 覧なさい** (8 taps). 覧る is a listed spelling
of 見る, which is common, while ご覧なさい as an entry is not, so the shorter span
wins on commonness. Left as is rather than raising the ichidan stem floor,
which would cost 見なさい.

### Bookmark highlighting: a chosen set of lists, deinflected while it is small

`bookmarkedIds` is every entry in every list. For one real library that is
RTK6th 2927, Hardest 153, Problems 736 and Common 8578, and measured against a
12,000-entry stand-in on a 3,000-character slice it marks **29.5% of the page
before any change** — which is why a word just saved did not stand out.

Deinflecting that same set was shipped in `caae544` and reverted in `fc28052`:
it took coverage to **57.1%**, half the page. The fix was the set, not the
matcher. Reader settings now show the lists as chips and a tap leaves one out;
the setting stores the **excluded** lists so a list made later is highlighted
without being opted in (`readerHighlightEntryIds`).

With the set under control, deinflection is back and gated on its size, because
what it costs depends entirely on that. Measured through the real function on
the same slice:

| entries | literal | deinflected |
| ------- | ------- | ----------- |
| 150     | 3.2%    | 3.6%        |
| 750     | 13.4%   | 15.4%       |
| 3000    | 13.5%   | 18.8%       |
| 12000   | 29.5%   | 57.1%       |

`MAX_ENTRIES_FOR_DEINFLECTION` is 3000. Below it the page stays readable and
のめりこんだ, 勧誘される, 退団した and やりこめてい all light up; above it the highlighter
stays literal, and a caller that does not say how big its set is gets literal
too. The kana guard carries over with one exception: a kana surface still loses
to the kanji its entry is written with **unless an inflection was undone to
reach it**, so a bookmarked 事 does not light up every こと.

Cost on the per-slice render path: 25ms and 71 queries literal, 71ms and 109
deinflected.

### A contraction fires on the surface as written, never on a rule's output

よっぽどほっとかれるか resolved as 弩砲, a crossbow. The span started inside よっぽど and
the chain ran どほっとかれる → passive → どほっとく → te-oku → どほって → te-form →
どほう. Three rules deep, each legal on its own.

Every contraction rule now carries `typeIn: RAW`, a bit only the untouched
surface has — every rule types its output as a real verb class, so nothing a
rule produces can satisfy it. Their own inflected forms are spelled out
instead: 置いといた, 置いといて, 置いとけ, 置いとこう, and the ～ちゃう equivalents.
This replaces the narrower `NOT_MASU_STEM` guard, which only closed the
masu-stem path and left passive open.

Zero corpus taps change, gate unmoved at 98.0% / 128. Checked directly:
よっぽどほっとかれるか now reads よっぽど and ほっとかれる → 放っとく, and 置いとく,
飼っとく, 読んどく, 見とく, 置いといた and 買っとこう all still resolve.

### Furigana picks the entry a word heads, and never writes over the book's own ruby

**Entry choice.** `batchLookup` took the first entry it found for a word, or
the first common one, with no ranking at all. 二度 is the headword kanji of にど
and a second spelling of ふたたび, whose headword is 再び; both are common, so
the tie fell to row order and the page read ふたたび in 二度くらいのペースで.
Entries are now ranked `common` then `heads this spelling` — the same evidence
the tap ranking has used since `3046072`.

Only for compounds. Every single-kanji entry is headed by its own kanji, so the
term is noise at length 1 and just reorders: unrestricted it turned 勢 from
いきおい into ぜい and 取 from とり into しゅ. With the restriction the sweep over
all 67,299 kanji-initial corpus substrings moves exactly 14 surfaces, 12 of
them better: 一二 じゅうに→いちに, 一向 ひたすら→いっこう, 一時 ひととき→いちじ,
上って あが→のぼ, 二度 ふたたび→にど, 御影 ごえい→みかげ, 極めた・極めてい・極めている
き→きわ, 目標 めじるし→もくひょう, 言付けた いいつ→ことづ, 黒人 くろうと→こくじん.

上って is a fix, not a wash: 上がる conjugates to 上**が**って, so the bare
string 上って can only be のぼって.

**Accepted regressions:** 真直 ますぐ→しんちょく and 身体 からだ→しんたい. In both
the rival entry genuinely uses that spelling — 身体 is a listed spelling of
体/からだ — so heading an entry is the wrong signal there, and in fiction からだ
is the commoner reading. 真直's true answer, まっすぐ, is unreachable either way.

76 multi-character spellings in the dictionary head two or more common entries,
so that many surfaces are still decided by row order. Not a problem anyone has
reported; recorded so the next person knows the term is a tiebreak, not a sort.
(It was reported later, for 出来 and 下手. The furigana no longer goes by row order there: see "The furigana
of a noun is first the usual word".)

**Source ruby.** An imported EPUB brings its own `<ruby>`, and a surface could
match across one: 拍手`<ruby>`喝采`<rt>`かっさい`</rt></ruby>` matches 拍手喝采.
`advanceHtmlPastChars` skips tags while counting visible characters, so the
replacement swallowed the source `<ruby>` open tag and left `<rt>かっさい</rt>`
`</ruby>` dangling — stray kana on the page, reported as 拍手喝采 being
furigana'd っさい. `spanCrossesMarkup` now refuses any surface whose characters
straddle a tag, and a shorter one that stops before it is annotated instead —
拍手<b>喝采</b> gets 拍手 and 喝采 separately, with the bold intact. Ruby was
only the case that was reported; an EPUB puts `<em>`, `<span>` and `<a>`
mid-sentence and every one of them orphaned its close tag the same way. The
check runs before the settings filter so a span that will never be annotated
cannot mark shorter ones blocked on its way past. Zero sweep changes: the
corpus is plain text.

### Name readings, ranked by how often a spelling takes them

JMnedict lists every reading a spelling has ever taken and ranks none of them.
杏子 offers thirteen, `scoreFuriganaNameMatch` scores them identically, and
`pickBestNameMatch` kept whichever row SQLite returned first — あんず, the
apricot, for a character called きょうこ. Nothing in JMdict, JMnedict or
KANJIDIC separates a reading people use from one merely recorded.

`names.name_freq` now carries how often a spelling is read each way when it
names a person, derived offline from Wikidata and validated against JMnedict
itself, so it can only rank readings the dictionary already lists. Method,
sources and limits: [data/README.md](../data/README.md). 59,414 pairs over
50,410 spellings; 48.2% of the 47,711 ambiguous spellings get a number.

**The counts are undercounts, not probabilities.** Two rules follow, and both
are load-bearing:

- **Never compare them across spellings.** 高遠's 4 and 洋子's 282 say nothing
  about each other. `pickBestNameMatch` breaks ties only between readings that
  share a `kanjiForm`, and leaves the contest between spellings to the score
  exactly as before.
- **Zero is not evidence against a reading**, only the absence of evidence.
  Most readings have none.

#### What the ranking fixed

|        | was      | now                       |
| ------ | -------- | ------------------------- |
| 杏子   | あんず   | **きょうこ** (26 of 33)   |
| 京子   | あつこ   | **きょうこ** (150 of 153) |
| 洋子   | きよこ   | **ようこ** (282 of 293)   |
| 五十嵐 | いかざき | **いがらし** (179 of 185) |

五十嵐 moves, and the earlier note under the numeral rule saying it "is still
いかざき" recorded that rule leaving it alone, not a claim that いかざき was
right. いがらし is the surname.

#### The name-against-word contest

Ranking the readings was not enough for 杏子: the word あんず still won the
separate contest over whether a name is what is written. Two things were wrong
there, and the fix is deliberately narrow because this is where the feature
could have turned into wrong furigana everywhere.

**The candidate-count penalty was backwards.** Thirteen readings read as −24
uncertainty even when 26 of 33 sightings pick one. A settled reading — at least
5 observations with at least 60% of them on one reading — now scores +4
instead, the same as a name with two or three readings and no evidence. **4 is
the measured minimum**: 0 leaves 杏子 at 87 against a threshold of 90, and 10
changes nothing that 4 does not.

**`exactCommonWord` was too generous.** It meant "a common entry matched this
surface exactly", but JMdict marks commonness per _written form_, and 杏子 is a
rare spelling of the common word あんず — which is written 杏. A word is only
treated as exactly-and-commonly spelled this way when the form itself is
common; where it is not, and the name reading is settled, the −28 becomes −8.

Three conditions, and all three are load-bearing:

- A **settled name alone** cannot beat a commonly-spelled word. 希望 stays
  きぼう however many people are called のぞみ.
- A **rare spelling alone** cannot hand the surface to a name. 真面 stays
  まとも rather than becoming the surname さなつら, which has one listing and
  no sightings.
- The word must be **common in the first place** (`isExactRareForm`). A word
  JMdict marks common nowhere has no common spelling to be a rare variant of,
  so without this the test reduces to "not a common word" and quietly discounts
  every exact match. It cost 和音 かずね for the musical chord, 一矢 かずや and
  一花 いちか out of their idioms, 古池 こいけ, 土方 ひじかた and 真平 しんぺい
  before it was caught — 258 spellings' worth.

Removing any of the three fails a test.

#### Measured

Furigana resolved over all 67,299 kanji-initial corpus substrings up to 8
characters, before and after, by `yarn sweep:furigana` — now a committed
harness rather than a script rewritten every time.

**68 of 67,299 surfaces changed. None gained a reading and none lost one**; the
change is always which reading. 67 are name-to-name corrections — 吉川 きかわ→
よしかわ, 多田 おいだ→ただ, 小倉 おくら→おぐら, 小日向 おひなた→こひなた,
徹 あきら→とおる, 渡 とさき→わたる, 遥 うらら→はるか, 潔 いさお→きよし,
見上 けんじょう→みかみ. The rest swap one obscure reading of a single kanji for
another, where neither was right before. Exactly one touches a word: 容子
ようす→ようこ, and ようす is written 様子.

One novel is a weak bound for the name-against-word half, so the same sweep ran
over **every multi-character name spelling that is also a written word — all
9,110**. **11 change**, none gaining or losing a reading, and they are the whole
exposure:

| surface            | was        | now        |                                  |
| ------------------ | ---------- | ---------- | -------------------------------- |
| 杏子               | あんず     | きょうこ   | the target                       |
| 容子               | ようす     | ようこ     | ようす is written 様子           |
| 梨子               | なし       | りこ       | なし is written 梨               |
| 貴男               | あなた     | たかお     | あなた for 貴男 is archaic       |
| 風太郎             | ぷうたろう | ふうたろう | ぷうたろう is slang              |
| 愛敬 / 智恵 / 澁谷 | —          | —          | same reading, only tagged a name |
| 小形               | こがた     | おがた     | accepted regression              |
| 真白               | まっしろ   | ましろ     | accepted regression              |
| 米蔵               | こめぐら   | よねぞう   | accepted regression              |

**Accepted regressions: those three.** 小形 (small size), 真白 (a variant of
真っ白) and 米蔵 (rice storehouse) are real words that JMdict marks common as
entries but not in these spellings, and each has a settled surname reading.

Separating them needs a different measurement: not which reading a name takes,
but **how often a spelling is a word at all** — counted over running text
rather than over people. See "What word frequency would and would not fix"
below; the source exists and is already downloaded.

**Not taken: the -子 class.** An earlier, broader version of the rare-form test
also fixed 光子 こうし→みつこ, 冬子 どんこ→ふゆこ, 和子 わこ→かずこ, 伸子
しんし→のぶこ and 塔子 ターツ→とうこ — 197 changes, and real improvements for
reading novels. They are gone, because they rode on the broken condition above
rather than on anything true: every one of those entries is not common, so the
test that was supposed to mean "a rare spelling of a common word" was only
saying "not common".

#### What word frequency would and would not fix

The missing axis is how often a spelling is **the word**, and the source for it
is already in the repo: the JPDB list (`scripts/lib/novel-freq.ts`, cached at
`.cache/jpdb-freq.zip`), built from anime, novels and visual novels and already
downloaded for `yarn build:jlpt`. Measured against the disputed spellings:

| should stay a word | rank   | should become a name | rank    |
| ------------------ | ------ | -------------------- | ------- |
| 希望 きぼう        | 1,254  | 光子 こうし          | 32,309  |
| 丈夫 じょうぶ      | 6,886  | 杏子 あんず          | 42,308  |
| 後味 あとあじ      | 14,319 | 伸子 しんし          | 107,168 |
| 一矢 いっし        | 17,787 | 冬子 / 和子 / 塔子   | absent  |
| 真平 まっぴら      | 25,721 |                      |         |
| 真白 まっしろ      | 25,873 |                      |         |

A cutoff near 30,000 recovers the -子 class and keeps 希望, 丈夫, 後味, 一矢,
真平 and 真白 as words. It is **not** sufficient: 一花 ひとはな is 44,931,
rarer than 杏子's 42,308 and therefore on the wrong side of any cutoff that
settles 杏子, and 古池 and 米蔵 are absent from the list entirely — the same
signal as 冬子 and 和子. Both read as part of live idioms or compounds rather
than as standalone rare words, which rank alone cannot see.

**The cost is a main-dictionary bump.** Word frequency is per JMdict entry, so
it is a column on `entries` in `dictionary.db` — the 120 MB file — which means
`DICT_BASE_VERSION` and a full re-download for every user, not the extended
tier's. `jlpt_level` would have been free but is NULL on every one of these
entries, since levels were only assigned to common ones.

`yarn check:tap-consistency` unchanged at 98.0% / 128 disagreeing pairs.

#### Still not settled

**後味 reads the surname ごみ** instead of あとあじ. It has no counts at all,
and zero is not evidence against a reading, so nothing here separates it from
高遠, which keeps たかとお on 4 sightings. The feature that does not exist in
JMdict or JMnedict does not exist in the counts either — this would need
evidence about how often a spelling is a WORD, which is a different corpus.

#### The tap side

`lookupExactName` ordered by nothing, so a tap on 杏子 led with あこ while the
furigana said きょうこ. It orders by `name_freq` now, readings with no count
keeping their existing order behind the counted ones, and the tap's
name-against-word contest is handed the same dominance and rare-spelling
evidence as the furigana pass, so the two cannot reason from different pictures.
That second part is **neutral on measurement** — no change across the 37,411
corpus taps.

The ordering applies to a **kanji query only**, where every row returned is the
same spelling. A kana query matches several spellings at once and the counts say
nothing across spellings, so ranking あゆみ's 歩美 against 亜由美 by them would
be comparing two different measurements.

The two paths still hold different bars deliberately: a tap needs 96 when an
exact same-span word competes (`AUTO_NAME_ONLY_WITH_EXACT_WORD_CONFIDENCE`)
where furigana needs 90. Nothing in the probe set disagrees because of it, but
that is where a disagreement would come from, not from the counts.

#### The column may not be there

`names.name_freq` arrived in extended DB v4, and a client can run v4 code
against a v3 file: an OTA replaces the JavaScript at once while the 116 MB
download happens in the background, and the local-install path opens whatever
is on disk without comparing versions. A missing column makes the SELECT throw,
which would take down the whole furigana batch rather than just the ranking,
and makes the tap name lookup return no names at all. `hasNameFreqColumn` asks
once per handle instead (`ext-columns.ts`).

### A dead end: ranking readings by how generic they are

Before any corpus was fetched, a cheaper idea was measured and killed: rank a
spelling's readings by how many distinct kanji take that same kana as a name,
recoverable from the shipped table with a self-join and no new data. It ranks
きょうこ first for 杏子, which looked like the answer.

It is noise. Against names whose reading is not in doubt it picks けいこ for
京子, ひろこ for 洋子, さとみ for 恵子, ひろみ for 裕子, かずお for 一郎 and
あき for 愛 — wrong on about ten of the thirteen spellings with more than one
candidate, on margins of 140 against 135. Counting how many kanji share a
reading measures how **generic** the reading is, not whether it fits this
spelling, so よしみ and ひろみ float to the top everywhere.

Do not rebuild it. It is cheap to try and it looks right on whichever case is
being tested.

### A deinflection the entry's part of speech cannot take is not a highlight

The bookmark highlighter enumerates every substring of a slice, deinflects
each, and paints anything whose deinflected form is a bookmarked entry. It
never asked whether that entry could take the inflection, so a noun could be
conjugated: している matched 汁 as a te-iru, く matched the noun 堰 as an
adverbial, だち matched the **prefix** 脱 as a masu-stem.

`deinflect` already carried the answer and nothing read it. Every rule records
`typeOut`, and `DeinflectCandidate.typeMask` is the class the resulting word
must belong to. `posTagsToTypeMask` maps JMdict's tags onto the same bits, and
`explainBookmarkedWordSurfacesInHtml` now refuses a match whose entry does not
admit the rule. The check is in the highlighter only; the tap path has its own
scoring and is untouched.

**Two things the obvious version gets wrong.**

_Any sense is enough, not every sense._ JMdict tags part of speech per sense,
and 勉強 is `n,vs`. Requiring every sense to admit the rule would delete every
suru verb.

_`typeOut` is what the next rule may accept, not what the entry must be, and
one word is reachable by several rules._ `deinflect` keeps one candidate per
output word — `seen` is keyed on the word — so when two rules reach the same
word, the first rule in the table wins and the second is dropped. That was
invisible while nothing read the class. It is not invisible now:

- 叱られる is 叱ら + れる, and both the ichidan `られる` rule and the godan one
  strip onto 叱る. The ichidan rule is listed first, so the candidate said
  "ichidan" and a `v5r` entry was refused. Same for 受け取れば.
- 来て, 来た, 来ない, 来ます, 来ました, 来ている all have a kuru rule **and** an
  ichidan rule reaching 来る. The ichidan one is first, and 来る is `vk`, so a
  bookmarked 来る lost every conjugation.

So `DeinflectCandidate` now reports `entryMask` beside `typeMask`: the union
over every rule that reached the word, where `typeMask` stays the first one
and goes on governing which rule may chain next. Twelve more `entryType`
exceptions would have been the wrong fix for the same bug.

**Three kanji 来-rules were simply missing**, and the ichidan rules had been
covering for them: 来なかった, 来れば, 来たら, 来られる, 来させる, 来よう, 来たり,
来ている, 来てる. Each only adds `vk` to a candidate the other rules already
produce, so the corpus tap diff over every position whose window contains 来
(6,679 taps) is unchanged by them.

**来い is deliberately not among them.** It has its own entry — 2742070, "come!"
— and adding the rule did not add a reading, it replaced the exact one:
tapping 来い then answered 来る and dropped 来い from the result entirely. The
same diff showed the rule's only other effect was an improvement (意図 stopped
swallowing the い of 来いと), and it was still not worth losing the headword. A
bookmarked 来る therefore does not light up 来い; 来い can be bookmarked itself.

**`exp` is read over the whole entry, not per sense.** 違う carries three
`v5u` senses and one tagged only `exp`; mapping sense by sense would read that
one sense as "no class recorded" and leave the whole verb unconstrained.

Classical classes (`v2*`, `v4*`, `vn`, `vr`) and `vz` map to no bit on
purpose: no rule in the table produces those forms, so admitting them could
only let a wrong path through. They are still reachable as the surface as
written. An entry tagged only `exp` is left unconstrained, because JMdict does
not say which class its tail belongs to and かも知れない does take a past.

**Measured.** Over `test/corpus/bocchan.txt` against a real 8,586-entry list:

| measure                     | before | after |
| --------------------------- | ------ | ----- |
| distinct surfaces           | 1,926  | 1,641 |
| painted boxes               | 4,298  | 3,375 |
| share of characters painted | 30.5%  | 23.4% |

**279 surfaces removed, none added.** 123 of the removals are cross-class —
the entry is a verb or an adjective, so the drop could in principle be a real
loss — and each was read individually: every one is an ichidan rule landing on
a godan verb (はない on 張る, わない on 割る), an IKU rule landing on a plain
`v5k` (やった on 焼く), or an imperative fragment (帰ろ, 力になろ). The other
156 are inflections of nouns and prefixes, which is the point of the change.

On the labelled page the same change takes 49 surfaces to 32, 31 boxes to 21,
and coverage from 31.0% to 20.9%; 11 of the fixture's 25 red expectations go
green. `yarn check:tap-consistency` is unchanged at 98.0% / 128 pairs.

**Accepted regression: たいてい.** Removing the wrong span はたい exposes a
wrong span under it. たいてい reaches 炊く through a three-step chain —
masu-stem, te-iru, te-form — every step POS-legal, via an intermediate
たいている that is not a word. Part of speech cannot refuse it; only a word
boundary can. It is in `knownRed` and belongs to the boundary work. Nothing is
worse than before: the character was painted either way.

### A highlight has to be a word the page says, not one its characters spell

Part of speech removed the impossible candidates. What was left was worse to
look at: real inflections of real bookmarked verbs, in the wrong place. はない
inside ではない is a legal negative of 張る. からず inside からずっと is a legal
negative of 刈る. 緒 inside 一緒, かし inside 何かしら, ひた inside ひたすら,
欲し and かった inside 欲しかった, おい and しい inside おいしい. Every one is a
word. None of them is the word there.

**Segment the slice, and keep a bookmark only where the segmentation agrees.**

The segmenter costs almost nothing, because the matcher already does the
expensive part. It enumerates every substring of the slice up to ten
characters, deinflects each, and asks the dictionary about every result — then
throws away everything that is not bookmarked. Keeping those rows instead, and
fetching `part_of_speech` for **every** entry reached rather than only the
bookmarked ones, is enough to know what is a word anywhere on the page.

A run of Japanese characters is then split by a one-pass dynamic program that
maximises the sum of the **square** of each token's length, with an unknown
character scoring −1. Plain longest-match is not enough: からず is a word, so
it wins the first three characters and leaves っ and と behind. Squaring makes
から + ずっと (4 + 9) beat からず + っ + と (9 + 1 + 1), and the preference
generalises — in a dictionary of 170,000 entries almost any two characters are
_something_, and the square is what stops those somethings from winning. A tie
goes to the longer token: 台所 + で and 台 + 所で score the same, and the page
means 台所.

A bookmark is painted where it is a token, where it is the noun a suru verb
was built from (勧誘 in 勧誘される — the bookmark the reader saved), or where it
is the leading half of an all-kanji compound. That last rule is what keeps
岩盤 inside 岩盤浴 while refusing 欲し inside 欲しかった: a kanji compound
decomposes into words, an inflected adjective does not, and requiring both the
token and the head to be entirely kanji separates them. The head must be at
least **two** characters — allowing one put a bookmarked single kanji back
inside every compound beginning with it (弱 in 弱虫, 数 in 数学, 病 in 病気),
118 boxes of the corpus, which is the noise this whole change exists to stop.

**The tap resolver was tried first and is both slower and worse.** Calling
`smartLookupWithOffset` once per proposed position costs ~5 ms, which is
1.5–2 s for a real slice (`calcCharsPerPage * 13` ≈ 3,350 characters, and it
grows as the reader prefetches); a slice-wide query memo saved 13%, dropping
the extended DB 25%, narrowing the window from 24 to 8 half. Matching **and**
confirming the same slice costs 105 ms end to end, of which the segmentation
pass is about 2 ms — and the SQL round trips went _down_, from ~366 to ~132,
because the sense fetch moved out of the per-word batch loop. And the resolver is the worse judge: it rejects 励み,
帰り and しめくくり, because tapping 励み answers entry 1557360, the **noun**
励み, while the bookmark is 1557390, the **verb** 励む. Demanding the tap's
entry id would delete the highlight that was explicitly accepted.

**The kana guard had to be narrowed at the same time.** It drops a kana match
for an entry the dictionary writes in kanji, so that a bookmarked 事 does not
light every こと — segmentation does not fix that, because こと is a token. But
ひたすら's only kanji forms are 只管, 一向 and 頓, every one tagged `rK`:
JMdict is saying the word is written in kana. The guard now ignores an entry
whose kanji forms are all `rK` or `sK`. That is 1,128 of 174,388 entries with
kanji (0.6%), and 116 of the 8,586 bookmarks measured against.

**Measured** over `test/corpus/bocchan.txt` with a real 8,586-entry list:

| measure                     | before phase 2 | after phase 2 | after this |
| --------------------------- | -------------- | ------------- | ---------- |
| distinct surfaces           | 1,926          | 1,647         | 962        |
| painted boxes               | 4,298          | 3,375         | 2,757      |
| share of characters painted | 30.5%          | 23.4%         | 19.4%      |

699 surfaces removed and 14 added. Every addition is the kana guard: ようやく,
わざわざ, どころか, ついでに, ちっとも, よっぽど, とうとう, において, はたと,
わざと, ずるい, しかも, けち, バッタ — kana words whose only kanji spellings
are rare. Removals were read in two samples, longest and shortest. The long
ones are all a truncation replaced by the whole word — 考え込んで by
考え込んでいる, 腰をかけて by 腰をかけている, 減りました by 腹が減りました. The
short ones are all a single character inside a real word — 泉 in 温泉, 鉄 in
無鉄砲, 験 in 経験, 腰 in 腰を抜かした, 詩 in 新体詩.

On the labelled page it goes from 21 painted boxes to 9, and from 31% of the
characters to 10.5%. What is left is 励み, 帰り, 岩盤, 流し, しめくくり, 夜更け,
ひたすら, 飽きない, 互いに — every span the owner accepted, the two that were
right but unremarked, and ひたすら, which he had asked for. **Nothing wrong is
left on that page.** `yarn check:tap-consistency` is unchanged at 98.0% / 128
pairs; this touches no part of the tap path.

**Accepted regression: より.** The page says というより, which is one token, and
より is not its head, so the one span the owner accepted that boundary
confirmation takes away is this one. Whether より is worth highlighting was
already an open question — it is a particle, it appears constantly, and it was
listed under density rather than correctness.

**Not done: positional spans.** Confirmation is positional but the protocol
still ships a set of surfaces, so a surface confirmed in one place is painted
in every place. On the labelled page only two surfaces recur at all and both
were already wrong, but the slice is twelve times the page and short kana
surfaces will recur. Making it positional means agreeing on character offsets
between the React Native side, which holds slice HTML, and the webview, which
holds a DOM it splices during pagination — they disagree about entities,
surrogate pairs, comments, and text outside `<p>`. It needs its own change,
keyed per block rather than per slice.

### A tap offers the bookmarked word inside its own span

Tapping takes the longest match it can and highlighting marks the smallest, so
the two routinely name different words on the same characters. The clearest
case is the one the owner found: the page says 励み, the tap answers entry
1557360 — the **noun** 励み, "encouragement" — and the bookmark is 1557390, the
**verb** 励む. The box and the dictionary panel were looking at the same four
pixels and disagreeing.

The lookup now appends one more word to its result list for each bookmarked
word painted inside the span it resolved. `DictionaryPopup` already renders
the results as a row of pills to choose from, so there is no new interface;
the pill is labelled with the **dictionary form**, not the page's spelling,
because 励む is what was asked for and two pills both reading 励み say nothing.

Two things make it honest rather than approximate:

- **It asks where the reader painted, not what is in the set.** The device
  paints greedily, longest first, never overlapping, so a surface in the set
  can be unpainted at a given position because a longer neighbour took the
  characters. `paintedBookmarkSpans` reproduces that scan.
  `bookmarks.painter-parity.test.ts` runs it against the real webview painter
  under jsdom on six shapes and asserts the same offsets — the webview has no
  dependencies by design, so the two cannot share code and are pinned
  together instead.

  **What that parity does not cover**, and it is worth being exact: the two
  run the same algorithm on different text. The device scans each `<p>` from
  its first character; a tap carries a window of about 35 characters that
  begins mid-paragraph. Greedy matching is not translation-invariant, so a
  window starting inside what would have been a longer match can offer a
  bookmark the device did not paint — surfaces 大人しい and しい, with the
  window opening at 人, is the shape of it. Rare, and in the wrong direction
  only (an offer with no box, never a box with no offer). Closing it needs the
  absolute slice offsets, which is the same thing positional spans need.

- **It costs the tap nothing.** The entry lookup runs after the results are
  shown and appends to them, guarded by the tap's placement id, so an
  overlapping tap cannot cross-contaminate. It reads the words that the
  matcher placed at each span of the current slice, and they are cleared when
  highlighting is off.

`results[0]` is never touched, so `yarn check:tap-consistency` cannot move,
and it did not: 98.0% / 128 pairs.

**Half-served, and worth knowing.** Choosing the pill opens that word's entry
and its SRS stats, which is what was asked for, but it does not shrink the box
drawn in the page to that word — the pill press calls `animateToWordIndex` and
sends no `highlight` message. Doing that needs the positional spans that are
still not done.

### A kanji word's kana reading loses to the word the characters already spell

Found on a second page of the same novel, 2026-10-01. Four highlights, one
cause:

| painted            | matching                     | the page actually says |
| ------------------ | ---------------------------- | ---------------------- |
| 東京**だけ**でも   | 抱く (だく), imperative だけ | the particle だけ      |
| 覗いていた**だけ** | the same                     | the same               |
| 「**いい**わ」     | 結う (いう), masu-stem いい  | 良い                   |
| 敷**きこんで**     | 着込む (きこむ), te-form     | 敷く + 込む            |

Each is a kanji-written verb reached through its **kana** reading plus an
inflection. The kana guard already refuses a bare kana match for a kanji word
— that is why a bookmarked 事 does not light every こと — but it lets an
inflected one through, because a page spelling a word in kana and inflecting
it is real evidence: のめりこんだ really is のめり込む, ふくれている really is
膨れている.

**The exception now stops where the characters already spell a different
common word.** だけ is the particle, いい is 良い, and reading either as the
kana of some kanji verb's inflection is the worse answer. "Different" is load
bearing: ついている is its own entry written out in full, the uninflected path
to it is already gone to the guard, and counting the entry against itself
would leave the word with no way to be painted at all.

Measured over `test/corpus/bocchan.txt` with a real 8,586-entry list: **962 →
919 surfaces, 44 removed and 1 added**, 2,757 → 2,141 painted boxes, 19.4% →
15.4% of characters. Every removal was read: あまり matching 余る where the
page means 余り, あれ matching 荒れる where it means 彼れ, かえって matching
帰る where it means 却って, つもり matching 積もる where it means 積もり, くれる
matching 繰る where it means 呉れる, いけない matching 逝く where it means
行けない — forty-three more of the same. The labelled first page is unchanged
at nine boxes.

**A correction to the `exp` rule came out of the same measurement.** An entry
with no word class of its own is left unconstrained, so that かも知れない can
take a past. That was reading **any** entry with an `exp` sense as classless,
and 棒 is `n,exp` — so ぼって was painted across the corpus as a te-form of the
noun 棒. `exp` now has to be the only class recorded.

### Negative ～ぬ, ～なく and ～なくて, and the guess they are

Reported from a novel: 広げた風呂敷を**畳まぬ**ようなもの printed じょう over 畳
and answered the tap with the mat たたみ, and 散歩に**誘わなく**なった printed
いざな — a girl's name out of JMnedict — and answered nothing at all. Neither
form was in the rule table.

- **～ぬ** is the ～ない of literary prose, parallel to the ～ず rules above and
  spelled out the same way per godan row, plus ichidan, する and くる.
- **～なく / ～なくて** is that negative's adverbial and its te-form, the half of
  誘わなくなった that is a verb. The adjective rule く→い already reaches 誘わない
  and stops there: nothing is spelled that way, and it types the result ADJ so
  no verb rule can follow it.

**Every one of them is a guess, and that is the load-bearing part.** The first
version of this change shipped the rules unmarked, and an adversarial review
found what that costs, over a population the corpus cannot reach — all 4,155
～ない-adverbial and ～ぬ dictionary surfaces, where **237 taps moved and 53 were
regressions**:

|                            | was               | became |
| -------------------------- | ----------------- | ------ |
| 問題**でなく**単なる誤解だ | で無い            | 出る   |
| **弛まぬ**努力             | 弛まぬ (たゆまぬ) | 緩む   |
| **卒なく**こなす           | 卒なく            | 終わる |
| 馬が**いななく**           | 嘶く              | 犬     |
| **せわしなく**歩き回る     | 忙しない          | 世話   |

Each of those surfaces is itself a dictionary entry, and the manufactured verb
beat it because `hasCommon` pays 100 against five points a reason. The repo
already had the answer — **a reading that needs no guess wins first**, the rule
that keeps にしては from being answered with にしても — so the rules now carry
`guess: true`, `deinflect` propagates a `guessed` flag (merging it, because a
word reachable without a guess is not one), and the gate was extended to the
three walks that never had it: the drag-selection expansion, `findFirstWord`
and `findBoundaryWord`. The furigana resolver asks the same question as a
**preference, not a weight** — commonness pays +120 there against −80 for a
deinflection, so a score could not express it.

Checked against every one of the 53: all fixed, and none of 畳まぬ, 知らぬ,
誘わなく, 出なく, 心配しなく, 消えぬ, 知れぬ is itself an entry, so every win
still speaks. Ordering cannot defeat the gate — the surface is candidate 0 and
the ADJ block precedes the negative block, measured over 747,558 surfaces with
zero counterexamples.

Three further guards, each from a measured failure:

- **`typeIn: RAW` on every rule.** ～ぬ is also a verb ending — the te-form rule
  んで→ぬ makes たくさんで a ぬ-verb — so without it a second pass strips the
  ending the first one produced: たくさんで answered 託す, んです answered 酢.
- **`stem: V1_STEM` on the three bare ichidan rules**, a new field holding
  what the character before the ending has to be. お小遣い**が**なくて passes a
  length floor, so the bare rule reached がる.
- **`minStem: 1` on the row rules, and none on せぬ / こぬ / しなく / こなく**,
  which are whole words with no stem at all.

**A bit leak the same review found, fixed here:** `ANY` is `0xff` and `RAW` is
`0x80`, so a rule whose output is typed `ANY` re-granted RAW — よぎなくさせる
reached 余儀る through the suru-noun rule, three rules deep. Rules that emit
`ANY` now emit `ANY_OUTPUT`, which is `ANY & ~RAW`. Latent today (余儀る and
程る are not words) and found by sweeping 827,842 dictionary forms.

**Not shipped here, deliberately:** ～ん (読まん), which came with JTN-297, ～ざる (行かざる) and ～なくちゃ
resolve to nothing at all. ～ん needs its own collision sweep before it goes
near the table — it collides with sentence-final ん, with のだ→んだ and with
every noun ending in ん, which is the over-broad shape that produced
たくさんで→託す in the first place.

### What a guess is allowed to land on, and the branch measured whole

A reviewer pointed out that the sections above each measure a 12,000-character
slice, not the corpus, and that the whole file is four times that. Measured
whole — **37,411 taps**, every character of `test/corpus/bocchan.txt`, this
branch against `origin/master`:

- **Word mode: 232 change**, all read.
- **Auto mode: 2,050 change** — 1,766 a kana run that was answered with a
  JMnedict name and is now answered with a word, 220 the word-mode changes, 60
  a real name the tap used to answer with a single kanji, 2 lateral.
- **`yarn check:tap-consistency`: 128 disagreeing pairs → 125.** The per-commit
  numbers above (126, 123) were each measured on their own commit; the branch
  as a whole lands at 125, the two pairs being the entry filter below refusing
  a span the gate had counted as agreeing.

That sweep also found the last defect, which the slice could not: the ～なく
rules reach する, the suru-noun rule then strips it, and what came back was
whatever stood in front — 釣や猟を**しなく**っちゃ answered the particle を,
足音も**しなく** answered 喪, ものでなく**っちゃ** answered ので, and 何にもせぬ
swallowed せぬ to answer the adverb 何にも. A guess claims the surface is an
inflected word, so the entry it lands on now has to be one (`entryInflects` or
`entryTakesSuru`).

**The flag is a question about the tap, not about one span.** It was declared
inside the per-length loop, so a guess was only ever compared with a literal at
the _same_ characters — and a common guess one character in then outscores a
rare longer literal, because commonness pays 120 and the extra character 100.
要求に**こたえられなく** answered 耐える off たえられなく, having thrown away
こたえる (応える, the reading the sentence wants) at its own span. Hoisted to tap
scope, where the walk is longest-first so the longer literal is always seen
first: **one corpus tap changes** (かもしれぬ → もし, which is what master
answers), and the gate reads 125.

A flat −150 score penalty instead of the skip was measured and is the wrong
shape: it reverts six of the ～ぬ wins and breaks 手はない, 訳はない and 気はせく,
gate 131. The scope was the bug, not the strength.

**The filter runs in every walk**, not only the tap: a drag answered
釣や猟を**しなく**っちゃ with the particle を long after the tap stopped doing it.

**That filter is on the literary negatives only, and the scope was measured
twice.** Over every suru-noun strip it moves 869 taps and takes
正直**にしていれば** from 直に to the broth 煮汁, 出たり**はいったり**して from
入る to 配流. Over the contractions and particle swaps — which have their own
filters already — it takes 虫の好かない from the phrase to 良く and すると to the
particle と. Narrowed to candidates this branch introduced, it moves 16.

**The costs in those 233, named.** All but one are the suru-noun proof closing
a position that is genuinely ambiguous, which is the trade `11eeebc` already
records:

- 安心した**らしかった** → しかった (4 taps). 安心したら is the conditional and
  proves ら closed; here した is past and らしかった is 〜らしい. Nothing in the
  kana separates them.
- 遠慮**するがいい** → がい (6), 説明**しようがない** → がない (3),
  勘当**すると** → と (4), 心配**しようと** → と (2), **しろと** → と (2),
  **したく** → くらい, **したに** → に, **したて** → て (3 between them). Same
  shape: a suru-verb's own kana closing a position a longer entry wanted.
- まだ**寝ぬ** → 寝ぬ/いぬ, an all-`arch` classical entry, where it used to reach
  寝る. The sole case in 34,527 synthetic ～ぬ/～なく surfaces built from every
  v5/v1 entry; the other ten literal-entry wins (叶わぬ, 思わぬ, 変わらぬ,
  漏れなく) are improvements. Letting an archaic literal lose to a guess would
  clear it, and nobody has measured that rule.
- 足音**もしなく** → 模する (2). もする is a real suru verb, so both filters pass
  it; `origin/master` answered もし there, which is no better. A commonness
  requirement would clear it and would cost 出揃わぬ, which is uncommon and
  right.
- なくなった → なった/ナウ (9), **くっちゃ寝** → ちゃ (3), なくてもいい → いいん
  (3), なくては → は (2). Tails left over where a longer correct span now wins
  in front of them.

Against roughly 185 taps that are the point: 知らぬ, 入らぬ, 知れぬ, 切れぬ,
消えぬ, 思えぬ, 心得ぬ, 似ぬ, 劣らぬ, 分らぬ, わからぬ, 出揃わぬ, もせぬ, はせぬ
(馳せる, where it was 蓮), 差支えなく, 行かなく, 聞かなく, 聞かなくて, 心配しなく,
鳴らなくて, 及ぼさなくて, 仰がれなくて, 待ってなくて, 動かなく, 殺さなく, 笑わなく,
寝なく, 癪に障らなく, 出来なく, 出なく, and the suru-verb splits やる, やろう,
やった, くれ, くれた, から, もの.

### A kanji followed by a particle is the particle

花のつぼみのような printed **あや** over 花, and 水の流れ printed **にず** over
水. JMnedict holds 花の (Ayano) and 水の (Nizuno); the furigana path takes a
name outright when no word covers the surface, the renderer takes the longest
surface, and two characters beat one. Both spellings have no observed
frequency at all — nobody has been seen reading 水の as にずの.

The ruby that came out is the tell: `stripOkurigana` had already cut the の
off, so the page got a reading over 花 alone that only the whole name has.

**Refusing every kana-tailed name was too wide, and review caught it before
this shipped.** Two separate costs, neither visible in the corpus:

- **33 place and person names lost their ruby entirely** — 十勝ダム, 一戸トンネル,
  三輪ひとみ — because their kanji prefix is also a `counter_readings` form, and
  a counter rejected by the `showCounters` setting shadows the whole span. With
  counters on, 17 of them printed the counter instead: 一戸【いっこ】.
- **The ◯◯通り street class was garbled, which is worse than absent.**
  三条通【さんじょうどお】り became 三条通【さんじょうどおり】り — the reading
  absorbs the り and the page reprints it. 94 of the 101 通り spellings changed.

So the guard is what the bug actually was: a name is refused only when the
surface ends in a **single-kana particle** (の, が, を, に, は, へ, と, も, や, か)
directly after a kanji. り, め and み are the name.

Measured over the corpus: **13 of 67,299 surfaces change, every one a junk name
reading going away** — 上の, 仲の, 坂の, 夢か, 木の, 東の, 松の, 水の, 浜の, 理の,
育の, 高の, 魚の. Nothing gains or reads differently. Over the whole kana-tailed
population (7,467 spellings) the narrowed guard changes 308 and loses **none**,
against 2,785 changed and 33 lost for the wide one; 帝国ホテル, 龍ヶ嶽トンネル,
三条通り, お染め, 晴み and 鉞り are all back to what they read before.

**ね, よ and さ are in the set too**, which review measured at 17 more junk name
readings going away (多ね, 晴さ, 嘉よ, 寧ね, 理さ, 里よ) and none lost. で earns no
place: no name spelling ends in a kanji plus で. The corpus is neutral to all of
them — the 13 surfaces it moves are the の cases.

**Accepted, and inherited rather than introduced:** a handful of single-kanji
given names spelled with one trailing particle still lose — 秋を (Akio) reads
秋【とき】を. All carry a frequency of 1 or 2, and the fallback is the kanji's
own word reading.

**One thing this does not reach:** a name entry short-circuits the JLPT level
filters and the word entry that replaces it does not, so under a restricted
level config 165 surfaces lose ruby that the name was carrying past the filter.
That is `entry.isName ||` in `shouldShowFuriganaForSurface`, not this guard.

五十嵐, 杏子, 丸木, 後味 and 西條 are unmoved — nothing written in kanji is
touched.

### A two-kanji name the counts have seen may override a one-kanji word

演じた**西條**さんがそばに来て: the furigana read さいじょう and the tap, on the
same two characters, answered 西/せい — "Spain". Tapping the second character
gave the name; tapping the first gave the word.

`AUTO_NAME_OVERRIDE_MIN_LENGTH` is 3, and the note beside it says what that
costs: "two-kanji surnames (渋沢, 山田), which still resolve to a single kanji".
The floor is there for two-kanji spans straddling a word boundary — 田先 out of
山田先生, 中電 out of 食事中電話 — and `names.name_freq` now separates those
cleanly: 西條 is さいじょう in **24** sightings, 山田 やまだ in 935, 渋沢 しぶさわ
in 34, while 田先 and 中電 have never been observed as names at all. A
two-kanji name with any observed frequency may now override
(`nameMayOverrideShorterWord`).

Measured over the first **11,296** auto-mode corpus taps: **12 change, all of
them names in the book that a tap used to answer with a single kanji** — 茂作 (was
作), 箱根 (箱, 根), 小倉 (小, 倉), 古賀 (古, 賀), 浅井 (井, three times) and
堀田 (堀, 田). Nothing else moves, in either direction.

The floor itself is untouched above two characters, and an uncounted two-kanji
spelling is still refused — which is the whole of what keeps 田先 out.

**A number is a count until the counts say otherwise.** Review found the
relaxation handing 鳥が**二羽**いた to ふたば, 全**三巻** to みつまき, 犬が**二戸**
to にと and 第**三章** to さんしょう — each a real span of the app's own
`counter_readings` table, each also a name somebody has been seen with once or
twice, and each returned as the _only_ result with no word to fall back to. A
span carrying a kanji numeral now needs **three** sightings rather than one
(`AUTO_NAME_OVERRIDE_NUMERAL_MIN_FREQ`). That clears every one of those at 1–2
and costs nothing real: 一郎 is 393, 三郎 334, 七海 38, and the corpus diff is
unmoved at 12. The floor is asked **before** the three-character shortcut, or
千万人 (no sightings at all) and 東洋一 ride in on length alone; over the corpus
that takes 五畳敷, 二十歩, 五十人 and 五万石 off the name walk, counts in all 14
of their taps. 1,334 of the 2,242 numeral-carrying two-kanji spellings lose the
override; 908 keep it.

**A name may not cut a word in half.** Reviewed against 236,778 characters of
modern prose rather than Bocchan — Wikipedia, bibliography-dense, the hardest
case for a name walk — the counted override answered 東京府と東京**市** with the
given name きょういち (15 taps), 外来**音** with らいね, 提出**元** with でもと and
分野**別** with のべつ: 45 wrong taps in 2,556, every one a span cutting a word
the walk already knew about (東京|市, 外来|音, 提出|元). The counts cannot
separate those from a surname — 京市 and 定家 are both one sighting and only one
is a name — but the surrounding text can, which is the question
`findOkuriganaStarts` asks of kana asked of kanji: a **common** entry that
covers the span's first character and starts before it, or its last and ends
after it, three characters out either way (`spanCutsAWord`).

Measured on the reviewer's 20 real-prose straddles and 42 confirmed wins: it
refuses **11 of 20** straddles and loses **0 of 42** wins — 西條, 堀田, 華山,
吉川, 浅井, 茂作, 箱根, 小倉, 古賀, 池上, 定家, 鈴木, 佐藤 all keep theirs. Only
common entries answer, because any entry at reach 3 refuses 14 and costs 滝山
(to 山城) and 家康 (to 徳川家). The nine it still allows are a name cutting
another name — 杉[藤]美代子, 桜[井]茂治 — where the neighbour is in no dictionary
at all, and catching those would be one name vouching for another.

**A kana name's ranking is not deterministic in the data, and nothing here
depends on it.** `lookupExactName` orders by `name_freq` only when the query is
a kanji form; for a kana query it selects no frequency and has no `ORDER BY`, so
`nameMatches[0]` is whatever SQLite returns first out of a `LIMIT 20` — and
さくら has well over 20 rows. `nameType` and `candidateCount` feed
`computeAutoNameConfidence` off that row. Review could not make it change an
answer and neither could I; recorded because the next person reading
`nameMatches[0]` as "the best one" will be right for kanji and wrong for kana.

**Only for the two-kanji override.** A longer name overlaps an ordinary word all
the time: asking the same question of every override takes フランクリン to
フランク and ゴルキ to ゴ, 125 taps of real names in this corpus alone.

**The bound, recorded because it is much wider than the two straddles above.**
**36,405** two-kanji spellings that are not dictionary words now outrank a
one-character word, **18,212 of them on a single sighting**. A synthetic frame
— `その{A}{B}を見た。` over the 11,248 pairs whose characters are each a common
standalone word and whose pair is not a word — flips **21,598 of 22,496 taps**
from word to name. Taken as shipped, because the frame is the thing being
measured there, not the language: two adjacent single-kanji words with no kana
between them is rare in real prose, which is why the same relaxation moves 12
taps in 11,296 of Bocchan and every one is a name in the book. If this ever
reads wrong in the wild, the fix is a frequency floor set from the
distribution, not another guard. `yarn check:tap-consistency` is word-mode and
cannot see any of this.

### With names on, a name does not end inside a word

今出発していいですか had 今出 いまで, a name, and 発 はっ alone behind it (JTN-250). The renderer takes the longest surface that starts
at a place, and JMnedict has a name for nearly any two kanji: 今出, 今見, 新条, 明日来, その美. A count already gave way to a common word that
begins in it and runs on, `isCutByWord`. Names ask the same now, before they are shown: 出発 cuts 今出.

Asked as the reader asks: `includeNames` and `showNames` true, counters as they are set, the kanji of all levels on, digits in full
width. The defaults of `resolveFuriganaBatch` also have counters on, which the reader has only if they are set.

| sample, names on and counters off | names before | names now | places changed |
| --------------------------------- | ------------ | --------- | -------------- |
| a tenth of Tatoeba, 24,903 lines  | 346          | 285       | 60             |
| Bocchan                           | 146          | 137       | 9              |
| a sample of other books           | 4,761        | 4,621     | 128            |

So one name in six was false in modern sentences. In all of Tatoeba and in a quarter of the other books the lines were looked through in which a
name of the table is followed by the rest of a common word: 561 and 313 places change. Each was read, and those of the sample too. Of these
1,002 twelve are worse, all in the books. A reader who did not know the rule judged 102 places of its first version without knowing
the sides: 97 are better now, three were better before, two are the same.

With names off nothing changes in the three samples, with counters on or off, nor in 832 sentences with する or 発 behind a number.
`yarn sweep:render`, which shows no names, changes in 0 of 100 chunks.

**What keeps a right name:**

- **It was seen at least 20 times**, `NAME_SEEN_OFTEN`: 田中 1,392, 宮本 461, 木下 236. Else 宮本家 would have 本家. The names that are there by chance
  were seen seldom or never: 今出 2, 今福 11 in 今福岡, 新条 0. A lower number saves nothing in the samples and keeps 犬飼 14 in 犬飼ってる.
- **The counts hardly know the names of today**: 颯太 0, 陽葵 2, 聡太 5, 陽菜 19, but 結衣 82. So the text behind counts as well: さん, さま, ちゃん,
  くん, たち, くらい, ぐらい and さえ, and 達 and 様 behind 人, and らし behind 平, 涼平らしい. 吉さ in 純吉さん is a form of 吉い to the check, and 人達 in 悠人達 is a word. 結衣人形 and 陽菜子供服 need none of it.
- **って and ったら, if it can be a given name**: 颯太って誰, where 太って is a form of 太る. In 犬飼ってる and 本持ってきた the names are surnames, and give way.
  Names without a class in the table count as given names, since 颯太 is one of them. Not before る, た, きた and the like: 今登ってきた.
- **A place whose name has another reading without its 市, 区, 町, 村, 県, 駅, 川 or 山**: 大分市 stays in 大分市内, as 大分 alone is だいぶ here, and so do 新宿駅前
  and 豊島区役所. The word behind loses, 内 うち. With one kanji before it only 市, 区 and 駅 count, 呉市内, and only if it can be no given name, as 一市 in 一市民 can. 仙台市内 is 仙台 and 市内. With only names on 仙台市 stays too, as 仙台 is a word and would show nothing.
- **市中区, 川下流, 川上流 and 川沿い**, where 市中 and 川下 only seem to begin in 横浜市 and 養老川.
- **A particle behind it**, 今出は: は, が, を, に, へ, と, も, の, で and や make no word of the last kanji of any name that was seen.
- **A word that is itself cut**: 中部 in 田中部長, where 部長 cuts it. But 発する does not cut 出発 in 出発する.
- **Markup**: a word that goes on over a tag or in the book's own ruby is never shown, so it cuts no name.

**Accepted, by name:**

| text               | now                   | why                                                                       |
| ------------------ | --------------------- | ------------------------------------------------------------------------- |
| 今野球, 中田舎     | 今野, 中田, as before | seen often, and there by chance; also 魚住まず, 夏海外, 小平地 and 白河口 |
| 平河口, 江本家     | 平 河口, 江 本家      | right names, but seen seldom; also 左門前, 岡山市庭瀬 (市庭) and 四五八嶋 |
| 颯太子, 颯真似     | 颯 太子, 颯 真似      | a name of today before the rest of a word                                 |
| 百恵みたい, 涼平ら | 百 恵み, 涼 平ら      | みたい is also the end of 今飲みたい, and ら that of 平らな               |
| 雪降ってほしい     | 雪降, as before       | the table has ゆきこ as a given name, and those stay before って          |
| 取上る, 振廻して   | 取 上る, 振 廻し      | names that had the reading of the verb or nearly so                       |

A pin on 家 is not used in 江本家 any more, since 本家 begins before it, as with any longer word. An extended database without the counts
knows no name that was seen often: until the new one is there, 宮本家 has 本家. A name that begins inside a word is another matter
and is not changed.

#### A name does not begin with a particle, and お伝え is no お伝

JTN-258: と美咲 had と美 とみ, a name of the table, and 咲 さき behind it. 美咲 is no common word, so `isNameCutByWord` cannot say it. But the names are few:
14 in the table begin with と, に, の or で before a kanji, と美, と志, に子, に奈, の村, の利, で実, で美 and the like, and nobody was seen with one. With
は there are three, は津江 and the like, which no text has, and with が, も, を, へ and って none. The 14 are not looked up for the furigana any more, `shouldConsiderNameFuriganaSurface`.

お伝えください had おでん, from the name お伝, and お伝わり as well. Both are named in `isNameCutByWord`. お伝は stays a name. A rule for every stem behind お was tried and
left out: it changed nothing else in the texts and read お七という as なな and お岩がきた as いわ, from 岩がき.

| names on                      | places with such a name | really a name | places changed, with お伝え |
| ----------------------------- | ----------------------- | ------------- | --------------------------- |
| all of Tatoeba, 249,030 lines | 129                     | 0             | 181                         |
| 25,393 lines of books         | 34                      | 0             | 40                          |

Each of the 221 was read, and none is worse. 122 of them are の村 のむら, where only the の over the kanji was wrong. The texts have few names of today: of 82 of those と and で
broke the four in 美, 美咲, 美月, 美羽 and 美桜. With names off nothing changes.

**Left as they are:**

- な子 in 真面目な子 and その子 are names of the table too. The reading is the same, なこ and そのこ.
- か乃愛 in とか乃愛 has か乃 かの.
- 彼ト美シイ and 此ノ村ニ, as old texts write, still have とみ and のむら: names in katakana are found by their hiragana, and ト沢 and ニ美 are names too.

**Accepted:** all 14 are lost, among them the given names と志, と志子, と志江, と女子, と美, に子, に奈, の利, で実 and で美.

### With names on, a number and a counter is a count unless people were seen with it

何本 was なにもと, 数本 かずもと, 三軒 the surname さんけん and 二羽 ふたば (JTN-273). The table of names has 1,141 that are a number, 数, 何 or 幾 and a
counter, and 783 of them won on a page, 724 of these seen less than three times. The tap asks for three sightings already
(`AUTO_NAME_OVERRIDE_NUMERAL_MIN_FREQ`), and the page asks the same now (`nameMayOverrideCount`).

- **A name seen less often is the count**, read by the counter table, also with counters off (`isRatherCount`). 数, 幾 and pairs such as 二三 are not in the
  table: there the number and the counter are read by themselves. It stays an entry of a name, so settings that show only some words cannot hide it, and
  it gives way to a word as before: 三丁 to 丁目 in 三丁目.
- **A name seen three times or more stays**, but behind a number it is the count as well, 二、三間 and 四五間 (`isCountHere`). Over a comma the numbers have to
  follow each other, or 八代 in 浩一、八代 would be one. A tap asks the same by `isNameCutOnPage`.
- **A title says that it is a person:** 七世ちゃん, 健二、三枝さん and 健三、四元監督. The titles are those of `TITLE_BEHIND_NAME`, 先生, 監督 and a few more, and 様 and さま,
  七世様, but not where guests are counted, 一名様, 二組様 and 七社様. 三口様 and 五間様
  are names yet.
- **A line break ends what stands in front**, on the page as for a tap: the 三間 of 二、`<br>`三間 is the name.
- **Left out** are 勝 and 戸 up to ten, as 十勝, 二戸, 五戸 and 九戸 are places, and 枝, 子 and 宿, as
  数枝, 七七子 and 三宿 are names, and 男 behind 数, 幾 and pairs. 六男 is ろくなん (`countLikeName`).

In all of Tatoeba and the books here 35,418 sentences have such a spelling. A name stood over 392 of them, 39 real names and 353 counts, each read:

|                                         | names right | counts right | won | lost |
| --------------------------------------- | ----------: | -----------: | --: | ---: |
| before                                  |    35 of 39 |   132 of 353 |     |      |
| now                                     |          35 |          280 | 157 |    9 |
| `isNameCutByWord` alone asked for these |          35 |          141 |  10 |    1 |
| every counter read as with names off    |          33 |          118 |  50 |   66 |

The table reads 本 as なんぼん, where names off has なん and ほん. Of the taps 13 change, all on 三間. With names off nothing changes.

- **Accepted, nine places:** 四山 しざん 2, 三手 みて 2, 十色 といろ 2, 八柱 やはしら, 三口 みくち and 幾間 いくま were right as names. Not in these texts: 七世は笑った, a given
  name without a title, 八石 はちこく, 十石 じゅっこく and 二柱 ふたばしら. 数面 was right as すうめん and 七袋 as ななふくろ. 数世 is かず and よ, 数山 かず and やま.
  A surname behind the number before its own, without a title, is a count: 誠二、三船、山田.
- **Still wrong:** 三行 is さんこう for さんぎょう, 15 places, as the table has only the 行 of banks. 一枝 is かずえ, 5, seen 13 times. 四間 and 三間 are rooms at 5
  places, よま and みま. 三服 has さんぶく, and 四十日, 百歩 and 千羽 are names yet, as the table goes to ten. 数 before 口, 戸, 片 and 葉 is かず, as with names off.
- **With counters on the fault is the other way round:** 三枝 has さんし and 四条 よんじょう, at 19 of the 39 real names. Not changed.
- This is no floor for names as such, which is rejected below. A number says what the word is if it is no name.

### A suru-verb noun proves its own kana tail, and the name walk refuses the same starts

海外へ赴任した**ため**だった answered したため — 認む, "to write down", in its
imperative — out of a span starting inside 赴任した.

"A span may not start inside a word" proves a position closed by looking the
kanji run and its kana up together and finding an **inflecting** word. 赴任した
deinflects to 赴任する, which no dictionary spells, and then to 赴任, which every
dictionary does — and that second step was counted as a chain through an
auxiliary and dropped. Stripping する off a suru-verb noun is not a second word,
so it no longer counts towards that bound, and an entry reached that way proves
the tail when it is tagged `vs`.

**Closing those starts exposed the other half.** The name walk had no such
guard, so with the word span refused, 注文したから came back as the surname
たから. Auto mode now computes the starts once and hands them to both walks
(`okuriganaStartsForTap`).

**What it costs, measured rather than assumed.** `okuriganaStartsForTap` runs
before the two walks and owns a second entry cache, so the main walk re-asks for
words the starts had already fetched. Instrumented at the `ReaderSqlDb`
boundary over 3,000 real taps against the shipped dictionaries: word mode 45.1
→ 45.0 queries per tap, and auto mode **163.3 → 145.9** — 11% _fewer_, because
the shared starts prune the name walk by more than the discarded cache costs.
Wall clock is 6.51 → 6.43 ms per tap in auto. Nothing to recover here; if the
double fetch ever matters, pass the cache in.

**And NAME mode, which review caught twice.** `autoLookupWithOffset`
computes the starts and hands them to both walks, but the reader calls
`nameLookupWithOffset` directly when the user switches to Names, and that call
had no starts at all — so name mode went on answering 注文したから with たから.
It computes them too now, when the word dictionary is open.

**And then the name walk's own hole.** A name may override a shorter word
outright when the surface is "an exact name match", and that accepted a match
on the name's **reading**: ためだった holds the reading of 為田, したから holds
多可良's. The override now asks that the surface be how the name is _written_ —
its kanji form, or the whole spelling for a name written in kana, so ひろし and
たけし still resolve (`nameSpellingIsSurface`).

Measured over the first 11,296 corpus taps. **Word mode: 15 change, all of
them a span that was cutting into a suru-verb** — 注文したから→から, 勉強してやろう→やろう,
合点したもの→もの, 紹介してやる→やる, 心配しなくって→って, 珍重してく→くれた.
**Auto mode: 489 change — 472 of them a kana run that was being answered with a
JMnedict name and is now answered with a word**: たから→から (24 taps),
いから→から (14), たのだ→のだ, ものか→もの, ぬから→から, なるの→なる, plus a
tail that reaches real words — いなが→云い, きなが→泣き, きでな→好き,
みもな→望み, しもなか→少しも, うがい→使う. Two are lateral (いなひと→ひとは,
junk either way). Gate 126 disagreeing pairs → **123**.

**Open, and pre-existing: a deinflected candidate that is not a guess is still
accepted on the dictionary alone.** Nothing requires the entry to be a word that
could have carried the inflection, so a past or a negative lands on a noun:
なった → ナウ (adj-na), 安心したらしかった → 死活, 選ばなくてはならない → 離る
(a classical bigrade verb that cannot take modern ない), といった → と言う (exp).
The obvious filter is in the file already (`entryInflects`) and the obvious
scope — every candidate with a reason — was measured here and rejected, because
an adverb reached by stripping する is a perfectly good answer. A narrower scope
that exempts the suru-noun step has not been measured.

**What this does not fix:** めだった still answers 目立つ. ため is a noun, so
its め is not okurigana and nothing proves the position closed; separating that
from a real word boundary needs segmentation, not a rule.

### A drag selection is answered with what it selected, first

Selecting **展開** in チェーン展開の新古書店 answered チェーン展開. The expansion
step — which tries substrings of the selection plus ten characters either side,
longest first — runs before anything else and returns on its first hit, so a
selection that is itself a word was never asked about. Reported as: "when I
drag EXACTLY a region I want the lookup restricted to that region, the opposite
of greedy walking both directions when I just tap."

A tap has no boundary, so it has to guess one. A drag is the boundary. The
selection's own spelling is now looked up first and emitted first, and the
expansion still runs and lands under it:

| selected               | prefix / suffix       | was                          | now                         |
| ---------------------- | --------------------- | ---------------------------- | --------------------------- |
| 展開                   | チェーン / の新古書店 | チェーン展開                 | **展開**, then チェーン展開 |
| べた                   | 食 / 。               | 食べた                       | **べた**, then 食べた       |
| 色い                   | 茶 / シャツ           | 茶色い                       | 茶色い                      |
| くもない               | 若 / という           | 若くもない                   | 若くもない                  |
| 若くもないというのに姿 | / 勢がよく            | 若くもない・というのに・姿勢 | unchanged                   |

Nothing is lost: a selection that is not a word still reaches past its own
edges, and a long selection still walks word by word with the suffix attached,
which is what 姿 → 姿勢 depends on.

**The selection cases in `lib/smart-lookup.test.ts` re-implement the walk** in
the test file rather than calling it, so they cannot see this change at all —
they pass before and after. `lookup.selection.test.ts` runs the shipping
function — including `autoSelectionLookup`, which is what the reader's default
mode actually calls and which nothing covered until review said so.

**A one-character drag does not count.** The reader emits a selection for a
single character (`touch.ts` fires on any non-empty range), and "the selection
first" there answers 意 ahead of 注意, 本 ahead of 日本, 気 ahead of 人気のある —
and in auto mode the primary result loses its name alternate too, because those
are attached per matched text. Two characters is the length at which a drag
says something the tap walk could not.

**The expansion step had no literal-first gate either**, which is where the
negative rules above would have spoken over an entry on a drag. It has one now,
as do `findFirstWord` and `findBoundaryWord`.

### A drag over one kana answers what a tap on it does

2026-12-31, JTN-298. A drag over に alone mostly answered ぬ "not". One kana was no selection of its own, see above, so the walk joined it to the letters around it, longest first: りんご|は was 語派, 高い|が 衣蛾,
りんご|や 五夜, 行きます|か すか, 静か|な かな and 一人|も|いない もう. Where nothing longer was found the endings were undone, and に is a stem of ぬ.

A tap on the same letter had the right word in all 33 sentences tried, so the drag asks it, the automatic tap in automatic mode and the other in word mode (`oneKanaInItsLine`). It has the ten characters
on either side that the page sends, where a tap has 15 and 20. A kana inside a word gives the whole word, 食べた for its た, or the name, メアリー. Taps are as they were, and so are a drag over a kanji, over
two letters, over ー, ゝ or half-width kana, and in name mode.

| a kana dragged alone, automatic mode                                  | places | right or as the tap, before |    now |
| --------------------------------------------------------------------- | -----: | --------------------------: | -----: |
| a word of one kana in Tatoeba's index, that word is first             | 14,156 |                       8,699 | 12,884 |
| of it に                                                              |  1,640 |                          32 |  1,448 |
| of it か                                                              |    314 |                          15 |    265 |
| any kana of Tatoeba and the books inside a longer word, as on the tap | 14,063 |                      12,526 | 14,056 |
| any kana that is a word by itself, as on the tap                      |  3,459 |                       2,257 |  3,458 |
| any kana inside a name, as on the tap                                 |    119 |                           0 |    119 |

No tap changed in any of them. A larger count before names were asked, 37,748 words of the index, had the same shares, 61 and 91 %. What the index has as one kana and the drag has not is mostly a longer
expression that a tap has too, では, それは and ですか.

**Lost**, 10 of the 14,156, where the tap itself is wrong or has a phrase, and the drag had the bare kana. These and others found elsewhere:

- The tap's own mistakes: 学校へ行こう is 並行 for へ, the commonest, あなたがしなくちゃ 餓死 for が, 私たちは良い友達 たちが良い for は, 上へ上がる 経上がる for へ, and in names １０人目の子供 目の子 and どういうものかを理解 かを理.
- Phrases: なぞを解く for を, 骨の折れる for の, 右へ曲がる for へ.

**Still wrong, as before:** いいですね and きれいですね are 脛 for ね, as on the tap.

A drag over one kana takes 14 ms on average and 126 queries, 7 ms and 103 before, on a busy machine.

### A drag does not inflect what never inflects

The tap asks whether an entry can be the part of speech its deinflection needs
(`entryAdmitsTapInflection`). The drag never did, so the noun 球界 was a reading
of きゅうかく, as if it were the adverb of an adjective, and なった was ナウ.

All four steps of a drag now refuse an inflection of an entry that never inflects,
one with no class but noun, na-adjective, adverb, pronoun, number, counter, prefix or
suffix: the expansion past the edges, the whole selection deinflected,
`findBoundaryWord` and `findFirstWord`. A suru noun keeps the inflections it has.

Measured on 13,677 selections of 2 to 14 characters, cut from the first 13,000
characters of `bocchan.txt` and from two children's stories, with the ten
characters either side that the reader sends:

| selection                | count  | any answer changes | first answer changes |
| ------------------------ | ------ | ------------------ | -------------------- |
| exactly one word         | 2,203  | 46                 | 0                    |
| several words, or a part | 11,474 | 547                | 177                  |

| selected                   | was  | now  |
| -------------------------- | ---- | ---- |
| 手が自由に**なった**       | ナウ | 成る |
| 何を**やっても**同じ       | 奴   | 遣る |
| 大人しくすれば**よかった** | 宵   | 良い |
| 到底人に**好かれる**       | 良く | 好く |
| 穴を**ほって**             | 報   | 掘る |

No selection is left without an answer. Where one starts or ends inside a word, one
wrong answer often replaces another: はもう was 鱧 and is 食む. A right word next to
the cut is lost now and then: ばいいのにと, cut out of 廃せばいいのにと, had のに and now
has 維那 and 二兎. Tried on 2,374 inflected forms that the drag used to find, of
every entry whose tags are unclear, 25 are lost, all of entries tagged as a suffix
and none a real form: 号室 as ごうしった, 伝い as 伝かった. ふつくしかった, slang for
美しかった, is lost too: the dictionary tags ふつくしい as a noun.

**The tap changes for です and でございます.** です is tagged as the copula and as no verb
class, so the question refused it: 山奥でした answered 出, and そうでした 総出. The four
forms a word in です has, でした, でして, でしたら and でしたり, are now let through, and no
other, because the rules read です as a godan verb and 英語でしましょう became its
volitional. 33 taps change in the two texts, all でした, all right. The cost: the
でして of 外でしてはいけない and 日本語でして answers です, where it answered 出. Both are wrong.
でございます has the same tag and the same four forms: でございました answers it instead of
で御座る. The two texts hold none. `check:tap-consistency` stays at 98.2% / 112.

**A tap goes on refusing ございます**, which is tagged as an auxiliary. Letting every
form of it through would stop a tap on ございません before the ん, as the imperative
ございませ.

**Left out: asking a drag the tap's whole question**, which also refuses a verb of
another class. With exceptions for unclear tags it changed 814 of the 11,474
selections instead of 547, and mended more: a drag over しましょう answered する, where it now has 知る and had 汁, and どうすればいいか
さんざん悩んだ found 散々 instead of いいかさ. But many words inflect although their tags do
not say so. 信ずる is `vz`, し得る `v2a-s`, 酷すぎる `adj-pn`, って言う `conj` and そうです
`int` and `exp`. Each list of exceptions missed another everyday form: でして, ひどすぎた,
って言った, そうでしょう. It needs a check that knows every tag, not a longer list.

**Rejected: the word as written always beats an inflected one.** It also fixes
嗅覚, and moves 474 of 11,034 selections, mostly the wrong way: いて becomes 射手,
みた becomes 与, がする becomes 臥する, よかろう becomes 良かろう.

### A drag over several words asks the tap where each one ends

A drag over 私のこと gave 私, のこ 鋸 "saw" and と, and one over 外にいました gave にい 二位 and ました 増す (JTN-198). It took the
longest match from the left, and that joins a particle to the front of the next word. Of 4,000 Tatoeba sentences
dragged whole, 1,326 had a word cut like this, 1,625 words, and a particle did it in 1,136. があ in 地震があった was
the most common, and there were 210 such forms in one sample, so no list of them would do.

A tap was already right at 1,103 of the 1,625. So the walk of a drag asks what a tap at its place answers
(`wordByTapsAt`), with the text before the drag as a real tap has it:

- **The answer counts if it begins there.** は in あなたは何を is たは to a tap, and the drag has shown あなた already. Then
  the drag takes the longest match, as it did.
- **The tap behind the word is asked too**, whether the word goes on. ま of まり is 間 to a tap and り is まり, and
  年老い of 年老いた is a noun until た. The word stays the shorter one where the next begins inside the longer: とき in
  するとき, though と is すると to a tap. Its answer has to reach the place asked, or a drag over これしかなかった never
  ends: な of しかなかった is しか to a tap.
- **A word that the end of the selection cuts** is completed, but no further than the longest match from its place
  would be. 3 of the 3,830 short drags reach further than before all the same, as they come to another place:
  くより[家にい]たい ends in いたい, where it had にい. 122 reach less far.
- **A kanji standing alone** keeps the entries and the order that a drag gave it.
- A drag over one word never comes to the walk and is as it was.

| Tatoeba, two samples                  | right before | right after | won   | lost | cut before | cut after |
| ------------------------------------- | ------------ | ----------- | ----- | ---- | ---------- | --------- |
| 4,000 sentences, 31,542 words         | 25,024       | 26,415      | 1,495 | 104  | 1,625      | 904       |
| 3,830 drags over 2 to 4 words, 11,395 | 9,017        | 9,580       | 577   | 14   | 433        | 233       |

None of the 118 short drags that one word answers has changed. Of 4,010 kanji standing alone 2 have, where a word
before them in the drag now shows one of their entries. In Bocchan 663 places of 1,270 sentences change and in the six
stories 477 of 771. They have no index to count by and were read. The taps are the same, 5,855 of them and 76 sentences,
and so is the furigana of 22,433 pieces.

**Speed.** One query for each form of each word was slow already. The taps share what they have asked, and the drag asks
for 40 places at once (`prefetchTaps`):

| Bocchan, median (worst) | queries before  | queries after | Node, ms before | Node, ms after |
| ----------------------- | --------------- | ------------- | --------------- | -------------- |
| a sentence              | 314 (934)       | 22 (58)       | 9 (44)          | 19 (53)        |
| 400 characters          | 5,084 (5,528)   | 256 (263)     | 131 (178)       | 262 (358)      |
| 1,000, the longest drag | 12,489 (13,243) | 569 (610)     | 311 (339)       | 580 (654)      |

Node reads the file itself, so a query is almost free there and the computing shows. On a phone each query crosses to
the native side and back. The first word comes after 15 ms for 2, as it waits for its 40 places. No phone was measured.

`toHiragana` took a third of that time and most text has nothing for it to change, so `inHiragana` looks first. It gave the
same for 500,926 spellings and pieces of text.

**Accepted, by name:**

- About 60 of the 104 are a longer entry where the index has two words: これ以上, コーヒーを入れる, 右へ曲がる, スポーツ記者.
- **わからない after か.** か was かわ 川 to a tap, so のかわからない had 川 and 駆る, though every other tap in it said 分かる. Of 250
  sentences with かわから or かわかり 136 had 分かる and 50 were left. Mended since, see the next section.
- **A right word that the next tap cuts into** ends too early: まだ in これはまだ is はま 浜 and だ, ただ in それはただ はた 旗 and だ, and
  ラクダが ラク 楽 and ダが. Of 47,132 words in 6,000 other sentences 13 are lost so, and 36 won.
- **すると for する and と.** 運動をすると has すると "thereupon", as と is that to a tap: 79 of 128 such sentences lost する. する
  has it still in 11 of 27 before とき and ところ, where 18 had. Where a tap on す itself says すると, as in 間違いをするところだった,
  the rest is ころ 頃.
- **なの** is な and の in 55 of 250 sentences that had it as one.
- **The tap's own mistakes are now the drag's too:** へ行こう 並行 "parallel" in 大学へ行こう, のなか 野中 in 水のなかに, したもの 下物,
  かと 過渡, かとい 勝つ in かということ, いド 緯度 in すばらしいドラマ, and in the books ホホ 頬 in ホホホ. To mend the tap mends them.
- **Words whose tags do not say that they inflect.** A tap refuses them and a drag does not, see the section before
  this one. A drag over just the word still answers it, but それはひどすぎたと思う has 火, 途 and 過ぎる, where it had 酷すぎる.
  So had し得た, なし得た, 信ずれば and 早すぎた, all mended since, see "A verb on a stem lends its class". 人気のあった, ざあました and
  って言った are still so. None is in the 4,000 sentences. What the drag had
  from that permission there and has no longer is mostly もい, でい, だとい and った.
- どしたくない 度する in a drag that begins inside など, な[どしたくない].

**Rejected:**

- **The tap at the first place alone.** 26,555 words are right by the index, 140 more, but that is それは as それ and は,
  which the dictionary has as one. It lost ような, とても, たくさん, お金, 年老いた and アイスクリーム, and イナゴ became 否 and ゴ.
- **Ending the first word as well where the next tap's word begins.** It mends わからない and leaves only 288 words cut. But
  the tap on は of あなたは is たは, so あなた became あな: 1,200 words won and 1,076 lost. It needs a way to tell たは from とても in
  はとても, and then it is worth more than all the rest here.
- **The tap's order for a kanji standing alone.** 43 of 2,988 had another word first, 今, 君, 時, 朝 and 額 among the wrong ones.
- **One tap after another, each with its own queries.** Right, but a sentence took 44 ms for 10 and a page 1.8 s for 0.3.

The marking of saved words has a splitter of its own, `segmentRun`, that cuts 637 of the same words. It is not changed here.

### A word ends with its paragraph

2026-12-30, JTN-244. The page has nothing between two paragraphs, and a tap sent the text of both as one.
After a heading, a line of verse or a list, which end without a mark, a word could reach into the next:
今日聞けば|かの幸 answered 馬鹿 for a tap on か, and 十二月二日|酔生夢死 二日酔い. A drag had the same around it.

Now there is a line break where the page starts a new line (`getTextFromPosition()` and its neighbours in
`reader-webview/src/text.ts`): between two blocks, a part of a paragraph on a line of its own among them, and at a
`<br>` or a rule. The books that Aozora marks up have line breaks in their text already and get no second one. A line break is
not one of the 15 and 20 characters. `tapOffset` counts it, as a place in that text, and the page does not have it.
That does no harm: an answer cannot hold one, so what is marked is found from the tapped character, on its side.

**A line break and not a cut.** A text that began with the paragraph would send each first character down the path
that the start of a loaded text then had, which knew no counts. It is gone, see "The first character of a text".

Before and after, on 103 of the 147 books of JTN-223, the others being marked up by Aozora:

| breaks                         |          tapped |   taps | reach across before | now | answer changed |
| ------------------------------ | --------------: | -----: | ------------------: | --: | -------------: |
| letters on both sides, words   |           5,760 | 31,500 |                 439 |   0 |            800 |
| the same, words and names      | 1,440, a sample |  7,842 |                 114 |   0 |            206 |
| up to 20 characters away       |   288, a sample |  6,372 |                  23 |   0 |             73 |
| a space or a mark at the break |  3,135, sampled | 15,404 |                   0 |   0 |              0 |

Of 100 changed answers, read at random, 73 are better, 23 were wrong and still are, and 4 are worse. Most of the
breaks are in 一握の砂 and 神曲. Of 1,203 drags at such breaks 41 changed.

On three parts of each of the 147 books, 141,004 taps send the same characters as before but for the line breaks, and
68,562 drags too. What is marked before the answer is there changed only where it had run into another line.

A drag over two paragraphs has the line break in its text too, as one in a book marked up by Aozora always had. So
have what is copied and what is explained, where it is one of the 500 characters. The dictionary apps under "Open in" get
the text without it, since theirs is a field for one line. Saved words and a long press look at one paragraph alone.

**Accepted, by name:**

- 朝はやく on は is はやく, 第三時 on 三 is 三時, 候 at the end of a line is こう and 諸天使 on 天 is 諸天. Each is what
  the same tap answers behind a full stop.
- A sentence of over 1,000 characters is cut anywhere to be loaded, and the page shows a new line there. A word at the
  cut is no longer whole: 九執|暦. That was at 23 of 1,691 cuts, for books read from the start.

### The first character of a text is tapped like any other

2026-12-31, JTN-244. The first character of the loaded text had a path of its own, `smartLookup` and `autoLookup`, which took the
longest entry: 今日は雨だ was こんにちは, 一 of 一九四五年 一九 and その事故 その事. They are removed, and `smartLookupWithOffset`
and `autoLookupWithOffset` answer there as at any other start.

| first words, right entry first | old path |    now | won | lost |
| ------------------------------ | -------: | -----: | --: | ---: |
| Tatoeba, 20,690 sentences      |   19,449 | 19,863 | 493 |   79 |
| the same in auto mode          |   19,385 | 19,802 | 495 |   78 |

What was lost had the same answer behind a 。 before. If every paragraph in the 147 books opened the text, 2,927 of 39,558 would
change, and each answers now as it does behind a 。, a line break or an ideographic space. Of 100 at random 46 are better, 25
were wrong and still are, and 29 are worse:

- **A kanji alone before another kanji**, 14 of them, 木下 as もく and 野口 as や, and 其 as し, 5. Mended since, see "A kanji alone
  before another kanji".
- The rest are さては, されば, こよなき and other words that lose their end, as elsewhere.

やしろの前 is や and しろ now, where it was 社. No sentence and no paragraph measured begins so. 疾き僕, 甘き雫 and 近きも遠きも have
no word any more, and in auto mode a name: 6 of the 39,558. The old path had 疾く, 上手く and 近く.

### A kanji alone before another kanji

2026-12-31, JTN-247. A tap on 今 in 今出発していいですか answered こん, on 君 in 君次第だ くん and on 時 in 病気の時見舞いに来た じ. Before a kanji
the tap preferred the word read on, as if the two were a compound. But a compound in the dictionary is found whole, so a kanji
that is left alone is mostly a word. The furigana asked `wordOfLoneKanji` there and was right. The tap and the drag now ask, in
this order (`usualWordOfLoneKanjiFirst`):

- **The counter of the page behind any number** (`counterBehindNumber`), before kana as well: 十数年 is ねん and not とし, 二三人 にん, 何枚
  まい and not ビラ. The furigana asked that table already. 棟 とう is in it since, on the page and in the tap: 二棟 にとう.
- **An affix, by the dictionary's tags** (`affixBeforeKanji`): behind a number a counter, and where neither a number nor a noun
  stands before it a prefix, 数 in 数羽飛ぶ. A prefix only where that spelling of it is common, so こん is none and 今出発 has いま.
- **Behind a number** (`wordBehindNumber`) a word that is read on, by the readings of the kanji, need not be common: ２杯飲む is はい,
  not さかずき. It has to be the kanji's own word, 条 じょう and not すじ, 筋. It goes before a suffix that is read kun, 字 じ in 140字以内, not あざ.
  100元 is げん and 20種 しゅ, both by name, as the words tagged as counters are もと, of plants, and くさ.
- **Behind a noun all is as it was** (until JTN-263, see the next section): what is read on goes first, せん in ブラジル戦先発 and ちゅう in 会議中話す, and the names are not asked. Only the
  usual word goes before it if it is a suffix as well, まえ in 二年前死んだ and ころ in ６時頃起きた, but not たか in 開成高出身, as
  こう is a suffix as well, a rarer one.
- **The word that a name begins with** (`wordInName`): 関 かん in 関羽, 平 へい in 平次, but 木 き in 木下. The name only picks among the words of the
  kanji and is not shown. It needs no frequency, and must not cut the next word, inflected or not: 星一 is none in 星一つ, nor
  間持 in 少しの間持っていて (`spanCutsAWord`, `beginsInflected`).
- **The usual word**, as before kana: `wordOfLoneKanji`.

Before all of these, 今 is こん before a term or an event, a closed list (`THIS_PERIOD_OR_EVENT`): 今学期, 今大会, 今会期, 今四半期, 今中間期, 今定例会,
今臨時国会 and the like. 今国会, 今年度, 今世紀 and 今季 are words of the dictionary. 国会は今会期中である and 今学期末だ are いま, where the sentence ends so, but
今会期中に and 今学期末で are not, nor is 今大会 one in 今大会社. Of 110 sentences written without knowing it the list wins 12 and loses 2, 今四半期決算, mended since, and 今大会の受付が終わった. 今学期末試験の真っ最中 is こん too. The
furigana asks the same function (`readingOfThis`): of 7,513 Tatoeba sentences with 今 14 change, all right, and no page of Bocchan. **Left
out**, as they are いま as often: 今場所, 今議会, 今公演, 今試合, 今合宿, 今選挙, 今五輪, 今遠征,
今調査, 今研究, 今企画 and 今改正.

In the 147 books one in 12 of the 238,375 places with two kanji was tapped, 19,865, and 753 answers changed. Of 100 changes read at
random before the names were asked, 51 were better, 34 worse and 15 wrong before and after. With them it is:

| the same 100 places    | better | worse | wrong before and after | as before |
| ---------------------- | -----: | ----: | ---------------------: | --------: |
| affixes and usual word |     51 |    34 |                     15 |         0 |
| names as well          |     50 |    19 |                     16 |        15 |

Of 100 answers that only the names change, 79 are better, 8 worse and 13 neither. One of the 8 is mended since, 土 in 土深く.

| Tatoeba, right entry first                     | before |  after | won | lost |
| ---------------------------------------------- | -----: | -----: | --: | ---: |
| a word of one kanji before a kanji, 4,243 taps |  1,047 |  1,825 | 782 |    4 |
| the same in automatic mode, as readers have it |  1,034 |  1,793 | 763 |    4 |
| every tap in 2,000 sentences, 33,730           | 28,566 | 28,580 |  14 |    0 |
| 2,547 sentences dragged whole, 19,894 words    | 16,957 | 16,959 |   3 |    1 |

The first two rows are against master with #273. The others, and the books above, were counted on the first version, which had no
uncommon counters and no 今, and took suffixes behind a noun by their tags.

In Bocchan 49 of 37,411 taps change in automatic mode and 6 are worse, 端渓 and 高柏寺; in word mode it is 58 and 11, 華山 as well.

Of the 100 most frequent such phrases none is worse, 今学期 only since the list, and 杯飲む is right only since the uncommon
counters. The first row was seen by the rule's author, so half of all places in the Tatoeba sentences without an index, 64,926, were
tapped too. In automatic mode 273 answers change: 248 are better, 15 worse and 10 neither. No answer covers other characters than
before, in either set.

120 sentences by somebody who did not know the rule: 78 right before, 105 after, none worse. A second reader's sentences found 条, 元,
弾, 基 and 字 worse than before behind a number, and 等, 戦, 者 and 場 behind a noun, and none of these is now. So 1,181 kanji were tapped behind
20, behind a noun in katakana and behind 昨日, and every change read: behind the nouns 14 change. The 209 counters of one kanji in the
counter table, behind 12 and 三 each: 266 of 418 have the reading of the table before, 371 after. 袋 behind a number is たい, as in the
table, and was ふくろ, which is said as well.

**Before a word that older books write with a kana less**, 今始る, a kanji alone is what it is before 始まる. The 159 such words that begin
with a kanji, in two forms each behind 12 kanji: 22 of 3,816 differ, most by a name, 朝加, or a whole word, 人懐かしい. 時明す, 後明す,
間明す, 後静る and 朝晴す are read as a name begins, as `beginsInflected` does not know the short spelling. The word behind answers
as before in all.

A tap takes no measurable time more, though the names are asked also where a longer word wins in the end.

**Accepted, by name.** The 19 that stay worse are:

- **Old or Sino-Japanese compounds that the dictionary does not have**, 9: 徴號, 金波玉液, 金帛, 事歴, 角風呂, 陰凉軒, 菊水帖, 下将 and 夷将. So is
  心字, which a test had as しん.
- **Names that it does not have, or has read otherwise**, 4: 関平, 孫乾, 高幹 and 裴元紹.
- **Affixes that are not tagged so, or not as common**, 6: 小歴史, 非社的, シケリア島, 予州の牧, 醍醐寺蔵 and けれ共.

In modern sentences the 4 lost are 高関税, 高福祉政策, 仏政府 and 三対一. 14 more were 今学期 before the list. 長安, 私本 and 調里坊 have the reading of
another name: なが, もと and さと.

Also worse in modern sentences, a few each: **a prefix that is not marked as common** or not tagged, 高報酬, 今場所, 金価格, 仏大統領,
露大統領, 西英辞典, 金選手, 他大学, 三対一; **a place or compound that the dictionary does not have**, 台南, 店休, 浄閑寺, 江枫, 白先.

**Rejected:**

- **An uncommon counter before every common word**: 2 won words lost again, ２行目 as こう.
- **No word as a counter that is a noun first**, for 元: バナナ二房 loses ふさ.
- **Suffixes behind a noun by the tags** (taken since, in the next section), せん, しゃ and だい though not common, 金 and 社 by name, and no suffix behind 昨日 or 結局: 107 of 113
  taps of the index behind a noun are right, 100 without it and 88 before. It needs four lists of words for 7 taps in 4,243.
- **To leave out the old rule and ask only the usual word**: 771 won and 94 lost, 大科学者 as おお and 会議中 as なか.
- **Names before affixes**: 55 modern taps lost, 大科学者 as おお and 就寝中 as なか.
- **Only names that people were seen with**: 関羽, 孫策 and 栄之丞 have no frequency.
- **Names without asking what they cut**: 24 modern taps lost, 星一つ, 床一面 and 今野球.

### A kanji alone behind a noun is its suffix

2026-12-31, JTN-263. 会議中に had なか over 中 and answered なか on a tap, トム君が きみ, フランス語力 ちから, ブラジル戦 いくさ. A kanji in no word
with its neighbours was the word it is the usual spelling of, also right behind a noun, where it is mostly a suffix. Before another kanji a tap
took what is read on, which is right for 戦 and wrong behind an adverb: 君 in 昨日君言った was くん, 店 in 今度店行こう てん. The furigana and the
tap now ask the same two questions (`suffix-behind-noun.ts`):

- **Which suffix can the kanji be** (`suffixOfKanji`): one the dictionary tags so, a common one first, ちゅう, くん, がわ. A rare one, せん, しゃ, だい, only
  where the usual word is read kun, so 気 is not け nor 字 あざ. None where the usual word is itself first a suffix or the only one, さま, まえ. Of the 3,260
  kanji that are a word, 116 have one.
- **What stands in front** (`frontOfKanji`), the longest word of the dictionary that ends there. Two katakana or more and a word of two
  characters are a noun, and the suffix is meant. One kanji that is a word may be the end of a name, 木 in 鈴木: only 君 is a suffix there. A word
  tagged as an adverb, 昨日, 今度, 結局, and a time or measure, その日, 午前中, これ以上, この場合, stand by themselves, and the kanji is its usual word. A number
  and a length of time are left to the counters.
- **Behind a count**, 三人 and ５メートル, only 分, 中, 間 and 札 are suffixes, ２ページ分 and 百円札. 上 in ５メートル上 is うえ, and 店 in 最低三人店に来る みせ.
- **Before another kanji** the tap also takes the usual word behind an adverb, and さま and あじ in 鈴木様到着 and チョコ味食べたい. Not for 上, 中 and
  小: 実際上, 今週中提出 and 比較的小範囲 were right.

JTN-247 rejected suffixes by the tags, as they needed four lists of words for 7 taps in 4,243. It had counted only places before a kanji, 143 of the 3,191 below.

#### Measured

Every word of one kanji behind a kanji or katakana in the index of all 152,571 indexed Tatoeba sentences, 5,267 places behind no number, right by the index:

|                        | alone there | before | after | won | lost by the index |
| ---------------------- | ----------: | -----: | ----: | --: | ----------------: |
| taps in automatic mode |       3,191 |  2,584 | 3,027 | 521 |                78 |
| furigana, names off    |       4,389 |  3,480 | 4,077 | 700 |               103 |

At the changed places word mode wins 541 and loses 80, and the furigana with names on wins 689 and loses 102. No answer covers other characters than
before. 中 ちゅう is 309 of the furigana, 君 98, 上 じょう 44, 内 37, 後 32. Right behind the digits or
kanji of a number nothing changes, 875 places.

**The index is wrong in nearly all that is lost.** It has トニー君 as きみ, 結婚後 as あと, トヨタ車 as くるま and 管轄下 as した. Four are lost for real: シンク下 か,
昆虫網 もう, 一階級上 じょう and ハイハイハイハイ風 ふう.

**The adverb is what makes it work**: without that question the rule, as first counted, lost 78 more taps and 81 more readings of the furigana, 最近車 しゃ and
昨夜君 くん.

| texts without an index, each pair of words once         | changed | better | worse | wrong before and after |
| ------------------------------------------------------- | ------: | -----: | ----: | ---------------------: |
| a quarter of the other Tatoeba sentences, behind a noun |      82 |     79 |     0 |                      3 |
| 2 of 40 parts of the books, behind a noun               |     139 |    115 |    10 |                     14 |
| the same texts, behind an adverb before a kanji         |      14 |      7 |     0 |                      7 |

**122 everyday sentences** by a reader who had not seen the rule: a tap is right in 103, 91 before, and the furigana in 109, 94 before. Behind a noun and a name 60 of
63 taps are right, 46 before. Five are worse, all in speech that drops a particle, see below. The reader then judged the most frequent changed pairs one by one: of 40 in
Tatoeba 39 are better and none worse, only 部屋中 is wrong as before; of 40 in the books 29 are better and 3 worse.

In Bocchan 15 of 7,754 readings on the page change and 11 taps in each mode, all to the better but 袱紗包, wrong before and after.
A tap takes as long as before: 35 ms in the median of 400, 34 on master, and 43 on a kanji alone, 44 on master. So does a page. `yarn sweep:render` changes in 12 of 100 chunks. A drag answers what the tap does: at 213 of the places it cuts the same words as before. The marks of
saved words do not change: behind a noun a kanji may be any of its common words, so ちゅう is marked in 会議中 if it was saved.

The page looks no further back than its own line, `textOfLineBefore`: 君 in `ダンス<br/>君と踊る` is きみ.

#### Left out by name

Ten kanji are words behind a noun, though tagged as suffixes, and stay what they were. All numbers are places in the books, or Tatoeba where it says so:

| kanji | why                                                                    |
| ----- | ---------------------------------------------------------------------- |
| 味    | み is a suffix of adjectives, 新鮮味, but 抹茶味 and チョコ味 are あじ |
| 女    | 負け犬女 and 意地悪女 are おんな, the only two in Tatoeba              |
| 男    | なん is of sons, 三男. All 17 are おとこ, 飛脚男 and 蜘蛛男            |
| 日    | にち is a counter. 返却日 and 代替日 are び, all 3 in Tatoeba          |
| 場    | ば in most of 89: 問屋場 11, 料理場 9, 工事場 9                        |
| 袋    | ふくろ in all 9, voiced: ゴム袋, 智慧袋                                |
| 御    | a prefix of what follows, 日光御修営, and no ぎょ                      |
| 表    | おもて: 江戸表, 大坂表 and 十五丁表                                    |
| 裏    | うら: 十四丁裏                                                         |
| 重    | the front of 重い and 重すぎる: カバン重すぎ                           |

#### Accepted, by name

- **者 is しゃ, also for もの, in the books**: 浪人者, 忠義者, 不敵者 and 他領者. By the word in front about 69 of its 187 places are もの and 118 しゃ, 観光者. In
  Tatoeba all 21 are しゃ, and nothing in the dictionary tells the two apart.
- **Names of places and words of trades in the books**: 大庄屋 だい, 瀬戸内市 ない, 伊吹山 and 後立山 さん, 河豚内 ない, 博多帯 たい and 石川島 とう, and 太刀風 ふう. 寺 is じ also in 清水寺,
  きよみずでら, 9 places of 217.
- **Speech that drops its particle behind a noun**: 財布家に忘れた け, 動画音が出ない おん, 荷物上に置いた じょう, 駅前店増えた てん and 彼女酒強い しゅ. In written text this
  is rare, and nothing in the dictionary tells 荷物上 from 地図上. Only 後で is known: 荷物後で is あとで.
- **中 and 間 behind a count or a time where a particle was dropped**: 三十分中で待った ちゅう and ５メートル間に柱を立てる かん, in no text here. この際器壁に うつわ, a tap in the
  books.
- **A cry in katakana is taken for a noun**, キャー人が倒れてる and ドンドン人が増えた じん, and so is a name that is not shown, ゲスト中村さん ちゅう with names off.

#### Still wrong

- **人 にん, 家 か, 高 こう and 場 じょう** in 告発人, 考証家, 桐蔭高 and ダンス場: measured for JTN-276 and left, see the next section.
- **What is no suffix by the tags**, before a kanji: 先輩声小さい しょう and 旅行金ない きん, 電車今止まってる こん.
- 四頭。, 五羽いた and 二杯と wait for the dictionary with the new counters.

#### Rejected

- **Only common suffixes**: 66 taps and 103 furigana less, せん, しゃ, だい and とう.
- **One kanji in front for all suffixes**, not only for 君: 田中 as ちゅう, 勝家 as け and 貼札 as さつ, in the books.
- **The suffix wherever the usual word is no suffix in any sense**: 上 stays うえ, which has one far down its list, in 65 places.

### 中 is じゅう all over a place, and 後に is ご and に

2026-12-31, JTN-276, on top of the section above. 部屋中 and アメリカ中 had ちゅう, as 会議中 has, 冬中 and 来月中 なか, and a tap on 帰国後に answered のちに. 田中君 had
きみ, as 中 is a time to the rule. In `suffix-behind-noun.ts`:

- **中 is じゅう behind a closed list of places and groups**, `ALL_OVER`, and behind 夏 and 冬. 店, 城, 村, 夏 and 冬 only alone: 開店中, 籠城中 and 越冬中 are ちゅう. Nothing in the dictionary marks a place, and ちゅう is right behind
  the other nouns. The list holds what the texts have, and 店, 病院, 台所, 近所, 家族 and ビル from the everyday sentences below.
- **中 is ちゅう behind times that have a length**: 近日中, 来月中, 数日中. Not 昨日 and 毎日, as in 昨日中に入った a particle is dropped.
- **中 has no kana of its own behind a noun** on the page: 休暇中には had なか for 中には, and 旅行中ずっと あた for a form of 中る. But 中ごろ, 中ほど
  and 中だるみ are words, 八月中ごろ.
- **夏中 is なつじゅう**, the second entry, and not げちゅう, of monks (`USUAL_READING`).
- **後に is ご and に** on a tap and in a drag behind a noun, as it was behind 二日. 荷物後で stays あとで.
- **君 behind a name that ends like a time** is くん: two kanji that are no word and end in 中, 日, 月 or 秋, 田中君 and 竹中君, and nine that are words too,
  山中君 and 春日君, with names off and on. But 今君が, 雨の中君が, あの日君に, 会議中君は and 元日君は are きみ.
- **會議中** is ちゅう on a tap too: the word in front is looked up in the forms of today, as on the page.

| population, each place read                                          | taps changed | furigana changed | worse |
| -------------------------------------------------------------------- | -----------: | ---------------: | ----: |
| 中 and 後 in Tatoeba's index, 575 places                             |           22 |               36 |     0 |
| 中 and 後に in the other Tatoeba sentences and the books, 632 places |           50 |               43 |     0 |
| 君 in Tatoeba and a third of its places in the books, 641 places     |            5 |                5 |     0 |

In 4 of the 36 the index has じゅう and the page now ちゅう, ３日中, 明日中, 来月中 and 会議中ずっと: なか and あた before, and both readings are said. The 5 are all 田中君. None of
the texts has 山中君, 春日君 or another such name, and behind the times of these texts, 昨日 and その時, 君 is きみ everywhere, as before.

**98 everyday sentences** by a reader who had not seen the rule: none is worse. A tap is right in 84, 70 before, and the furigana in 88, 71 before. Six words of
the list come from them, so this flatters it: without those the tap is 8 better and the furigana 11. The reader's further sentences found 開店中, 八月中ごろ,
昨日中に入った and 雨の中君 worse in the first version, and none of them is now.

**Rejected or left, with the numbers, so that nobody counts them again:**

- **じゅう behind every noun that does not take する**: 13 taps won and 45 lost, 休暇中 and 空気中. Behind a noun with する ちゅう is right 315 times and じゅう 3.
- **人 にん behind a noun with する**, 告発人 and 耕作人: 1 place in Tatoeba, and in the books about 25 won and 4 lost, 生活人 and 特定人.
- **家 か behind a noun with する**, 考証家 and 喫煙家: 1 place in Tatoeba, and about 12 won and 5 doubtful in the books, 隠居家 and 管領家. Another 22 without する,
  商業家 and 芸能家, stay け, as nothing tells them from 水戸家.
- **高 こう**: no place alone in the index and no school in the other texts. たか of 桐蔭高 is tagged as a suffix too, 生産高.
- **場 じょう**: する does not tell 水泳場 and 発着場 from 料理場 and 工事場, ば. ダンス場 is there once.
- **町中** is まちなか first, as in the dictionary.

### A phrase that only seems to stand there

2026-12-31, JTN-290. A tap on 何 in 何ですか answered 何で "why", 何を in 何をしていた the cry 何を "what?!", 時には in ７時には "sometimes", 本の in 本の値段 ほんの "mere", and
について in シャツについている "about". JTN-285 had read 2,749 taps and found about 3 in 1,000 of this kind.

**Counted first**: every run of words of Tatoeba's index, 152,364 sentences, that joined is also one entry of the dictionary and holds a particle: 32,736, of 509 phrases that do so
5 times or more. Most mean the same either way, 前に, 雨が降る and 後で. A few phrases make up nearly all that are wrong, and they are of two shapes:

- **It is several words by what stands around it** (`isSeveralWordsHere`, with `SEVERAL_BY_CONTEXT`): 何を but for 「何を！」, 何と before 言う, 時には and ときには but where a clause begins or
  behind は, から, けど, a て or たり, 本の but for 本の少し, ところを but for お忙しいところを, からだ behind a verb and before a pause, をもって and について before いる and くる, その実 before 験. Only where a
  clause begins one word are それで, 所が, 所で, いいから and ということは. Never one are 本に, 物の, のなか, がよく, かよく, だか and 木の下, which is no このした.
- **It ends inside the next word** (`WORD_THAT_IS_CUT`): 何で in 何です, にも in にもっと, でも in でもう一度, これはと in これはとても, にしても in にしてもらう, ことので in ことのできる.
  Or it begins where none can (`NO_WORD_BEGINS`): 死に in 買い物をしに行く, but not in 理解しにくい, 思想 in 失敗しそう and 出し in 留守だし.

| phrase                                                                                       | places where the index has several words | the tap had the phrase | now | places where it is one word | lost there |
| -------------------------------------------------------------------------------------------- | ---------------------------------------: | ---------------------: | --: | --------------------------: | ---------: |
| 何を                                                                                         |                                      610 |                    610 |   7 |                           1 |          0 |
| 時には, ときには                                                                             |                                      182 |                    177 |   2 |                          38 |          1 |
| 何で, なんで                                                                                 |                                      218 |                    218 |  41 |                         428 |          0 |
| 本の, 本に                                                                                   |                                      204 |                    179 |   4 |                           7 |          0 |
| ところを                                                                                     |                                       77 |                     76 |   1 |                           3 |          1 |
| ということは                                                                                 |                                       64 |                     64 |   2 |                          21 |          2 |
| をもって, について                                                                           |                                      151 |                    122 |  45 |                       1,157 |          0 |
| からだ                                                                                       |                                       86 |                     68 |  12 |                          12 |          0 |
| しそう, しに, だし, 何と                                                                     |                                      181 |                    172 |  44 |                         259 |         13 |
| にも, でも, にしても, これはと, ことので, しかも, まいとし, ではないか, ちょっと見           |                                      507 |                    356 | 211 |                       1,699 |          0 |
| だか, それで, 所が, 所で, いいから, その実, 木の下, のなか, かよく, がよく, 物の, ここに来て |                                      565 |                    379 | 129 |                         510 |          1 |
| **together**                                                                                 |                                    2,845 |                  2,421 | 498 |                       4,135 |         18 |

At most 260 places of a phrase were tapped, and the count scaled. The 13 of 何と are 何とおっしゃいます, where 何 is right as well.

**In the books** 1,827 places of 36 phrases were tapped, at most 60 each, and the changes read: the same picture, 如何ですか is no 如何で "how on earth" either, and
none is worse. Still the phrase, as before: その実景, その実否, 考えられないからだと私は and だれなんです.

**149 everyday sentences** by a reader who had not seen the rule: of 84 where the phrase is not meant 59 have the word itself, 5 before, and of 65 where it is 52, as before. Most of the others have
a longer phrase that is right, 本の少し and 調子がよくなる.

**から and だ behind a verb or adjective**, 必要としているからだ, 寒いからだ and 食べるからだ, are "because" and not 体, on all three letters, where a pause, と思う, った, ろう, よ, し or けど follows. 体 stays
before の, が, を, に and で, behind な, and where a clause begins. In Tatoeba the tap had 体 on 83 of 86 such places, and has it on 12, mostly behind one that ends in て, 暗くなってからだった. All 12 that are 体 stay. In the books 155 of 529 changed, one for the worse:
柔らかいからだ before a note of the editor.

**か behind いる** began a word of its own: 蟹 in 迷っているかに見えた, 鴨 in 云っているかも知れん, 替え, 辛い in いるからいい, 烏 in いるからすぐ and 甲斐無い in いるかいないか. The tap was asked on か of all 914 いるか of
Tatoeba and the books. 31 answers changed, all of them from such a word to か or から, まいるか 真海豚 in 「なんでまいるか」 among them. One place each of かれ, かお, かたち, かべ and かごかき is left: they are words, and only the sentence tells them from 彼 and 顔.

**A second reader's 66 sentences** found nine kinds of phrase that the first version had cut and that are one word: だから時には, おしゃれなんです, 寒いところをわざわざ, 和風だし、, それでしょうがなく and なんでしょうゆ,
何といい天気, について来期 and をもって来店, まいとしたくさん, その実中身は and からだと心. Each is a test now. A second look at the mends found six more, both ways: かえる,
かもめ and からす behind いる, 笑ったり時には, とにかくいいから, 煮干だし, 何と答えが, and 行かないってことに, where ことに is no adverb. The full tests found one more, 好いんでしょう, whose ん is のです.

**Time per tap**, 200 taps, both versions turn about, on a machine that was busy: 132.6 queries for a tap in automatic mode, 133.1 before, and 137 ms on average, 147 before. In word mode 72.0 queries, 72.4
before, and 57 ms, 54 before. No more than the machine's own noise.

**The review of the pull request** found six words more that only begin like what the rules look for, and four are mended by a tighter condition: わらって時には in kana, 何と書類が, where 書く asks for kana
behind the kanji, について before くれぐれも and いたずらに, and まいとしてがみを, where まい|として asks for a verb in front, 泣くまいとして. Of the 229 places of these in Tatoeba and the books
three changed, all better: 毎年 in 笑うまいとしながら, 見まいとしながら and 見せまいとしました. The other two are rare and stay: その実行動しない has 実行, and 鴨 in
池にいるかもに餌を and 蟹 in 岩の下にいるかにも look like いるか and a particle.

**Left:** それで behind でも, でもそれで結局. ほんの but for the listed nouns in 本の, and the surname のなか in kana. それで and これで behind a comma, 足が痛いなら、それで, look the same as the conjunction. 中には in 冷蔵庫の中には is "inside" and not "among them", and 時の is 時の人 only sometimes: the entry says both.

### もの behind a count is も and の

2026-12-31, JTN-296. A tap on も in ５０万人もの子供たち, 何十もの家 and ４０％もの生徒 answered もの 物. It is も and の where a number or a count stands in front and a noun, or what
goes before one, stands behind (`SEVERAL_BY_CONTEXT`). A count is the number alone, 何十 and 数千, or with up to three kanji, a unit in katakana or letters, or つ behind it, so there is
no list of counters. もの stays the noun before a particle, だ, a question mark or a pause: ３幕ものの劇, 百円ものを買う, ２年ものだ and これは何年もの？. In ２００本もの木 it was
本もの, 本物. ものの behind a count is 物 and の, 二十年ものの梅酒, and no "although", which stands behind a verb or adjective.

Every もの near a number in all of Tatoeba and the books was tapped, 327: 167 answers changed, 129 and 38, all of them read, and none is worse. The tap on も in 何人もの, 何倍もの and 幾つもの
has 何人も, as before.

**40 everyday sentences** by a reader who had not seen the rule: of 24 with も and の 22 are right, 1 before, and of 16 with another もの 13, 11 before; the other three have a longer phrase that is right, 一点もの, ものにした and
もの申したい. A second look by the same reader found "a mere" lost before 数 and 半, 二人ものの数分で, which is mended.

**Left:** もの書き in 何十枚もの書き損じた便箋, のらねこ in 何匹もののらねこ, and nouns in kana that begin like a particle, 何羽ものにわとり, but for a few animals and にんげん. もの "of that age" right before a noun, 10年もの国債 and 三年もの味噌, was right and is も and の now, as nothing in the letters tells it from 三年もの歳月, and so is
もの before a verb, 三日もの食べてない.

### A phrase that is cut leaves its letters to no word from the side

2026-12-31, a mend of the section above. Once ところを is two words, い, と and こ of あぶないところを spell いとこ 従兄弟, and a tap answered it. The count of JTN-290 had looked only at the first letter of
each phrase. This time every letter of every phrase that it newly cuts was tapped before and after, 7,712 places in Tatoeba and the books, and each answer read that begins in front of the phrase or
ends behind it. Most were right, 至る所, 養成所 and 五月のなかば. The wrong ones are refused by the same two lists, `WORD_THAT_IS_CUT` and `NO_WORD_BEGINS`:

- いとこ and かなとこ 金床 before ろ, あぶないところ and 静かなところ, also without を, where they were wrong before;
- しね 死ね in 仕事だしね and 忙しいしね, but not 早くしね; けだし 蓋し in だけだし and わけだし; しな 品 in わけだしなあ;
- おか 丘 and かげ 影 in のおかげです. おかげだ had them before, since おかげ is not marked as common and おか is.
  おかげです was おかげで for a while, as the small dictionary has only that, and a tap there answered 御 in all 40 places. With JTN-288 it is おかげ and です where the dictionary has おかげ, and with the small one the first three letters are still おかげで;
- はな 花 in これはなんですか, and のです on its ん; なんで in なんですって;
- たとい 仮令 in 会えたということは, ばい 倍 in 行けばいい, いか in いいから, 或る時 in 時間があるときには, 尊き たとき in 出たときには, 意図 in 泣くまいとした;
- うそ in もうそれで, くそ in とにかくそれは, 過疎 in かそれ, 猛虎 in もうここに, もうす 申す in もうすぐ, てくだ 手管 in きてください;
- 途に就く in ジャケットについている and あとについて.

| places where a letter answered such a word | places | before JTN-290 | with it | now |
| ------------------------------------------ | -----: | -------------: | ------: | --: |
| いところ, a letter with いとこ             |    591 |            211 |     229 |   0 |
| なところ, a letter with かなとこ           |    342 |             10 |      10 |   0 |
| おかげ, a letter with おか or かげ         |    347 |             48 |      88 |   0 |

The new conditions themselves were checked the same way: of 2,084 places where one of them applies, as varied as the texts have them, 649 answers changed. All were read. Two were worse, それですっかり and
あとですっかり, and are mended, and a reader found five more, おととい|うちに, 母がある時こう言った, お加減 in kana, うそのように behind も and いからーめん, mended too.

**Accepted:** なかま 仲間 behind の and before で, クラスのなかまで遊ぶ, is なか and まで, as in all five places that the texts have. ここんところ has 古今, and had ここんとこ. 太い in ふというどん is kept, but not where another kana stands in front, あのふというどん, as とうふという
and ぎふという have the same letters. **Left:** かお in 人達だかおわかり, のけ in 物のけ and ものを in ものをもって, and 鴨 in 池にかもしれっと混じって, which looks like かもしれない.

### An expression does not begin with the suffix of the word in front

2026-12-31, JTN-284. A tap on 中 in 空気中には answered the expression 中には, なかには, and so did 時には in 試合時には, 君たち in 小林君たち and 中の人 in 江戸中の人, the last two
on the page as well. The dictionary has some 1,500 words that begin with a kanji that can be a suffix and go on in kana.

- **What follows the kanji tells them apart** (`mayBeSuffixAndMore`): nothing but particles, たち or ら, or の and a noun, goes on behind a suffix. 下さい, 大いに
  and 生まれ stay, and verbs and phrases that only begin like a particle: 分からない in 意味分からない, 間に合う, 設立間もない and 被害後を絶たない. The first version refused
  those too, and only a reviewer's sentences showed it, as its count had left out the verbs. 生で, 主に, 然も, 態と and 品もの stay by name.
- **The kanji has to be the suffix there** (`readingAsSuffix`), one answer for the page, a tap on the lone kanji and one on the expression. The tap then finds 中 and
  には by itself, also from the kana. 人の中の人, 世の中の人 and 昨日君たちに stay, as nothing there takes a suffix.
- **A pronoun stands by itself**: 彼女時には厳しい is ときには and 僕君たちを きみたち, and 彼女酒強い さけ. Only 側 is a suffix behind it, 彼女側. Of the pronouns of one kanji
  僕, 俺, 私, 彼 and 誰 count, as 吾 is mostly the end of a name, 健吾君.
- **三人分の and テニスボール大の** stay expressions, as they are read alike. 後で stays あとで, but 結婚後でも is ご.
- 後に in 帰国後に needs no rule of its own any more.

Counted at every place in all of Tatoeba and the books where a kanji that is the suffix of the word in front begins a word of the dictionary or a form of one, with kana
that may go on behind a suffix: 468, each once, verbs too.

|                                   | changed | better | wrong before and after | read alike | worse |
| --------------------------------- | ------: | -----: | ---------------------: | ---------: | ----: |
| taps on the kanji, automatic mode |      82 |     72 |                      8 |          1 |     1 |
| furigana, names off               |      46 |     43 |                      2 |          0 |     1 |

By expression: 中には, 中にも and 中でも 30, 君たち and 君ら 13, 時には and 時の 12, 上は and 上では 7, 中の人 5, 家の人 4 and 側から 4. The one that is worse is ドウモ君らしい, as
a cry in katakana is taken for a noun. Wrong with another word are taps on 章太郎君たち, where 郎君 cuts the name (until JTN-279), and 伊吹山の家, a name.

**88 everyday sentences** by a reader who had not seen the rule: a tap is right in 82, 73 before, and the furigana in 82, 77 before. One was worse, 僕君たち, and is mended.

**Accepted:** speech that drops a particle behind a noun that is no pronoun, 先生君たちに会いたいって くん and 荷物後でもいい ご. So are phrases with の and
kanji only, 授業上の空だった じょう and 女優時の人になった じ. No text here has one. In
インターネット上では a tap answers ネット上, which cuts the word, but じょう is right.

### 君 behind a name is くん

2026-12-31, JTN-279. A tap on 君 in 太郎君 answered 郎君, ろうくん, in 健二君 二君 and in 和夫君 夫君, and 君 was きみ behind 健一, 浩之, 隆 and 美咲, on the page too: 173 of the 300
most frequent given names had くん on a tap. The names are in the extended dictionary, which a page does not have with names off. They are not needed. What
stands in front of 君 is decided in one place (`frontOfKun`), and `readingAsSuffix` of JTN-284 answers with it for the page, a tap and 君たち:

- **君 is くん behind any kanji**, be it in no word, 隆, or a word that is meant otherwise, 一 in 健一, 内 in 竹内 and 誠. It is きみ behind an adverb or a time, 昨日君 and あの日君,
  behind a pronoun, 俺君 and 彼女君, and behind a few that have no such tag, 皆, 何, 本当 and what ends in 前, 後 or 末: 食事前君.
- **A name that ends like a time** (`isNameLikeTime`) is two kanji that are in no word together, 田中 and 広末, or in one that is not common, 山中, 春日, 村中 and 越前.
  元日, 正月 and 食後 are common. 望月, 野中 and 朝日 are too, so they are in the code by name. 行中 is a rare word too, but in 旅行中君 the common 旅行 reaches
  across its front (`isWordAcross`), and it is a time. So are 産日 and 出産 in 出産日君. In 昨晩春日君 and
  山本朝日君 晩春 and 本朝 reach across as well, so 春日, 朝日 and seven names in 月 are left out of that by name.
- **No word begins with the end of a name** (`isNameAndKun`): 郎君, 夫君, 二君, 美君, 人君, 明君, 大君, 忠君, 仁君 and 遊君, ten of the 39 words of one kanji and 君, are none
  behind another kanji but 御. 主君, 諸君 and 貴君 stay in 御主君 and 学生諸君. A drag asks the same.
- **博君 is no name, ひろきみ**, on a page with names on or on a tap. The table has 49 of one kanji and 君, and none has a count of people. 淀君 and 犬君, いぬき in the
  Tale of Genji, stay.

| 君 is くん, before and after, against master with JTN-284 |        tap | page, names off | page, names on |
| --------------------------------------------------------- | ---------: | --------------: | -------------: |
| the 300 most frequent given names                         | 173 to 298 |      179 to 298 |     207 to 298 |
| the 300 most frequent surnames                            | 275 to 296 |      273 to 296 |     273 to 296 |

君 stands behind a kanji in 657 places of all of Tatoeba and all of the books, and begins no longer word there. On a tap 157 change, 139 of them 郎君, nearly all in 一太郎君, and on the page 20 with names off. One is
worse, on the page, in a line of a Chinese poem, 吾始遇君如旧知, where a tap had くん before. Behind a name it is never きみ in these texts.

**140 lines of dialogue** by a reader who had not seen the rule, among friends, in a school and in older speech: of 70 with くん a tap has 70, 46 before, and of 66 with きみ 52, 50 before.
None is worse. In the first version 晩ご飯何君が was, and 越前君 and 唯君だけを, which the reader found in the code. A second
reader of the merged code found 昨日俺君のこと and 今日山中君と, and 昨日 before another name or pronoun is what lines of dialogue had not shown. So every word of one to four kanji
in the dictionary was put before 君, and 20 usual fronts, 昨日 and 先輩, before each of 44 names, pronouns and times, and
300 surnames before each of 3,000 given names: of these 900,000 full names 894,354 have くん, 709,526 before, and 3 have lost it. What is still worse is named below.

No other kanji changes but behind 千秋, which is a noun like others now: 千秋家 is け and 千秋店 てん, いえ and みせ before. In every twelfth sentence of both texts, 24,885, with names off and on, and in 12,090 taps the only difference is one 正夫君. A tap makes the
143.6 queries it made and takes 7.4 ms in the median, before and after, and a page makes the same 24 queries. In the quieter of two
runs a page of 1,000 characters took 108 ms and 110 before.

**Accepted, by name:** 日本一君が好き and 学年一君, as 健一君 has the same shape; 越後君, whose 越後 is common; 前月君に, 別日君と and other times that are not marked common; 課長大前君, where 長大 is a word; 結婚式日君, where 結婚 ends in front of the rare 式日; 昔明君がいた and
日本国大君, now 明 and くん, and so 先日夫君を and 忠臣二君に; 或日君が; 名前君 and 男前君, now きみ for the sake of 食事前君; 去年夏君と, where 夏 is taken for the name; the uncommon names 忠君, 仁君, 明君, 大君 and 辻君 with nothing in front, which are words.

**Still wrong:**

- **きみ behind a noun with its particle dropped**, その話君にした and 先生君のこと褒めてた: all 14 of the reader's lines that are still wrong. It has the shape of 山田君 and バカ君.
- **裕貴君 and 大貴君** are 貴君, きくん, on a tap and on a page with names off, as before: 貴君 is a word that stands behind a kanji in the books, 私貴君.
- **A saved 夫君 is marked in 和夫君**, and in name mode, where a reader asks for names only, 博君 is found as before.

#### 田中 behind another kanji

2026-12-31, JTN-291. 田中君 was くん alone and きみ in 昨日田中君 and 先輩田中君, as 田中 is in no word and its 中 looked like the one of 授業中 there. None of the texts has one, but they are everyday
speech. `isNameInNoWord` now goes by name behind other kanji:

- **田中**, also in 部下田中君, though 下田 is a word, but not in 秋田中 and 早稲田中, all over a place, by the kanji in front of 田, for eight places.
- **Ten more surnames in 中 and the given names in 月**, by the kanji they begin with, if no word ends right in front of the last one: 竹中, 畑中, 浜中 and 美月, 菜月. With 田中 these are
  90 % of the people with a surname in 中 that is in no word.

| 君 is くん, by the rule                               |       before |        after |
| ----------------------------------------------------- | -----------: | -----------: |
| 39 surnames in 中 behind 32 everyday words            | 189 of 1,248 | 539 of 1,248 |
| 20 names in 月 behind the same words                  |   254 of 640 |   472 of 640 |
| 300 surnames before 3,000 given names, 900,000 in all |      894,354 |      895,550 |

No name is lost. In 100 lines by a reader who had not seen the rule 42 have くん, 41 right and 12 before, and in 58 君 is "you", 57 right before and after.

**Rejected:**

- **Any two kanji in no word are a name if a common word ends in front of them.** It needs no list, but a noun may be in no word as well, 合唱祭, 受験期 and 推活, or be one kanji, 塾, so 合唱祭中君は and
  今日塾中君の were くん. A sweep over the words of the dictionary does not show that.
- **All surnames in 中**: 川中, 谷中, 森中 and 沖中 are also 隅田川中, 世田谷中, 一晩森中 and 帰沖中.

**Accepted, by name:** 今朝畑中君を, if the fields are meant, 向日葵畑中君 and 来広中君; other places in 田 and 浜, 梅田中君, 池田中君, 豊田中君 and 長浜中君, all over 梅田, as the code names eight places only. 油田中 and 水田中 count as the name. **Still wrong:** 部下山中君, as 下山 is a word, and rarer names, 昨日川中君 and 昨日深月君.

### A tap asks the page how 何 is read and where a name ends

2026-12-31, JTN-259 and JTN-260. The furigana had functions for both that a tap did not ask, so the page showed なん over the 何 of 何冊
and the tap answered なに, and 今 on the page of 今出かける was the name 今出 いまで to the tap.

- **何 before a counter** (`readingOfWhat`): the tap puts なん first where the page does. In neither is it one where a common word begins at the
  counter, 本気 in 何本気になってるの, unless a number stands in front, 十何年来.
- **何万 and 何億**, which neither had, are なん in both, as are the other powers of ten. 万引き, 万歳, 億劫 and 兆候 are no numbers.
- **何時 with nothing of a longer word behind it** is なんじ first and いつ second. The other words with two readings keep their order on a tap, see
  "The furigana of a noun is first the usual word".
- **A name that a common word cuts** (`isNameCutByWord`, asked through `isNameCutOnPage`) is no name to a tap in automatic mode either. The
  walk goes on to the next name, as on a page. This is what mends 山田先生 too: 田先 is a name in the table and hid 山田 from a tap on 田.
  Where a reader asks for names only, all are found as before.

Counted in all of Tatoeba, 249,030 sentences, and in the books, names in every fifth sentence of them only. Every change with a name was read.
何 changes in the same way in word mode and in both kinds of drag. Names cut by a word are asked for in automatic taps only.

| places                               | changed | worse |
| ------------------------------------ | ------: | ----: |
| 何 before a counter, on a tap        |     219 |     0 |
| 何万 and 何億, on a tap and a page   |      28 |     0 |
| 何時 where Tatoeba's index has it    |     175 |    15 |
| 何時 in the books                    |      48 |    37 |
| names in Tatoeba, the first answer   |     119 |     0 |
| names in the books, the first answer |      59 |     5 |

Another 143 places in Tatoeba have 何時 without the index, nearly all なんじ. Of the 178 with a name 43 are 明日 before 来る, 開かれる and the like, and in
80 the name that was hidden is found, mostly 山田先生, 伊藤教授 and 古山博士. In 131 more only a second answer comes or goes, a name under the
word. In Bocchan 清和源氏, 大方 and 十何年 change, the second by such an answer.

A tap in automatic mode makes 136.1 queries for 135.8 and takes 37.0 ms at the median for 35.9, both versions in turn on a loaded machine. In lines with
four kanji in a row it is 159.5 for 158.5. Word mode is as it was.
Tap consistency is as before in both modes, 99.0% with 55 pairs in word mode on the first 4,000 characters. `yarn sweep:render` changes in
0 of 100 chunks, as Bocchan has no 何万.

**Accepted, by name:**

- **何時 in older books**, where it is mostly いつ. In 28 of the 48 places the book prints いつ over it, and a tap does not follow that: it is sent the
  text only, without the book's readings. 何時となしに and 何時とは無く have none printed and are なんじ too. いつ is the second answer.
- **Places before a word that begins in their last kanji**: 叡山道 is 叡, あきら, and 山道, 安堂寺町角 is 安堂寺 and 町角, 寺町通り 寺町 and 通り, and a tap on
  the 石 of 赤石山系 gives 石山. 岡山市庭瀬 has 市庭, as on the page. 川岸 cuts no river, 隅田川岸, as 川沿い does not.
- **何代わりに and 何倍返し are なん**, as only a word of kanji is asked for behind the counter.
- **何本家にありますか, 何本店に置いたの and 何本線を引きましたか are なに** for 本家, 本店 and 本線, on the page too, where they were なん. No text here has one, nor one of
  the 何本気 and 何台所 that are won for it. 何倍増えましたか, 何円高 and 何世紀末 are なん.

**Still wrong:**

- **何 before a counter that `counts.ts` did not list**, 何軒, 何杯, 何便, 何羽: mended since, see "A counter behind a number is read as one".
- **今本を読む, 今道を横切る and 今成田空港に** stay names, 9 places. No word cuts 今本, and it was seen as a name 6 times.
- **立代り, 置戸棚, 追廻り and 立昇った** have a name of one kanji now, where they had one of two.

**Rejected:**

- **何 as なん before each word that the dictionary tags as a counter.** 駅, 山, 社, 味, 流 and 子 are tagged, and 何駅, 何山 and 何味 ask which one, なに. So is
  話 in 何話した.
- **何分 as なんぷん first.** All 15 in Tatoeba are, but some 22 of 29 in the books are なにぶん, 何分よろしく.
- **To refuse a name only where it would win.** 山田先生 stays 田 then, as 田先 never wins and still ends the walk.

### A rare word gives way to a common one that begins inside it

2026-12-31, JTN-261. 今彼女と会う had 今彼 いまかれ, "present boyfriend", and 女, 日本文化 日本文 and 化, and 雨降ってる 雨降 あめふらし, a sea slug. The page and a tap both
take the longest word, and names asked already whether the next word cuts them. Now a word does as well (`isRareWordCutByWord`), with
the same `isCutByWord`: a common word or verb begins inside it and runs on, and is not cut itself. It is asked only where

- **the word is not marked as common**, 今彼 but not 今晩;
- **it has no number**, as 二時 in 二時間 has rules of its own;
- **the common word begins where the longest word in front ends**, behind 今 in 今彼女. 瀕 of 瀕死者 is none, and 高齢者 does not cut 最高齢 in 最高齢者, as 最高 would be
  read there first;
- **it is no place that has another reading without its last kanji**: 宮城県 in 宮城県内 stays, as 宮城 alone is きゅうじょう. Names have that rule too;
- **no する, すぎる, たち, そう, って or particle follows**: 産出しやすい, 級友たち, 門限って, 阿母さん;
- **what follows fits a verb**, if the verb has one kana only (`BEHIND_PLAIN_FORM`): 書く in 字書くの is one, and not in 申請書ください, nor 長い in 番長いる or 住む in
  永住むり. A few longer ones are named, 痛みたい in 胃痛みたい (`WORD_BEHIND_NOUN`). Texts hardly have such speech, so a count does not show it: the rule was
  tried on 26,845 rare words of kanji before 88 words that follow a noun in speech.

Counted in all 249,030 sentences of Tatoeba and in every fifth sentence of the books. The rule can touch 4,256 contexts, and in 572 the reader had
the rare word:

|                                           | Tatoeba | books |
| ----------------------------------------- | ------: | ----: |
| places that change                        |     326 |   219 |
| the page changes                          |     301 |   216 |
| automatic taps won by the index, and lost | 414, 36 |       |
| the same in word mode                     | 412, 36 |       |
| drags that change                         |     301 |   215 |

Of 100 changes in the books, drawn at random and read, 79 are better, 12 worse and 9 neither, and of the 134 in Tatoeba in sentences without an
index 5 are worse. They were read before JTN-269, which mends some more: 事故 in 重大事故, where a tap had 大事故. A tap makes 137.1 queries for 137.0 and takes 46.2 ms at the median
for 45.4, both versions in turn on a busy machine, and 159.4 for 159.2 in lines with four kanji in a row. Tap consistency
is as before in both modes, and `yarn sweep:render` changes in 5 of 100 chunks, six lines of Bocchan and all for the better: 赤|手拭 for 赤手|拭,
大学|卒業生, 法律|学校 and 西洋|料理屋.

**Accepted, by name:**

- **The 18 places that the index calls lost.** Eleven are no worse, 楽観|主義者, 平等|主義者, 創造|論者, 近代|科学技術, 火災|警報機, 総|売上高, 突然|死んだ and 毎|食後. Worse are
  赤紫色, 東大卒, 英仏語, 吹奏楽隊, 流水中, 空文化 and 所出よう. They have the form of 今彼女: one kanji, and a common word of two.
- **Others in Tatoeba**: 消化管内視鏡 is 消化 and 管内, 未読本 has 読本, 古新聞紙 新聞紙, and 大 in 大嘘つき is だい on a tap, though おお on the page.
- **In the books**: 弾性的, 晩食後, 無電機, 東国人, 本邦人, 名産物, 金銀座, 東海道筋, 公方方, 清風船に, 壮快楽天 and 乗組ませて, and outside of the 100 敵陣中, 農学士, 旗本格, 野人的 and
  巻物差しあげ. Old prose puts more words of kanji side by side.
- **In speech, from the review**: 番長いや, 企画書くしゃくしゃ and 山本人に聞いた, where 山本 is a word too and no name any more.

**Still wrong:**

- **A common word is not refused**, 今朝 in 今朝食を食べた, 全人 in 全人類 and 今日 in 今日本語を. See the first of the rejected. Nor is one whose entry is common under another
  spelling. The words that matter in speech are named since, 頭痛 in 頭痛い, see the next section.
- **スペイン風 in スペイン風煮込み** is the flu, as the dictionary spells it so too, and 今次の電車 has 今次. No word cuts either.
- **A kanji left in front can have two readings**, 御 of 御手紙 ご on a tap and お on the page. A drag over 今 alone in 今彼女 answers 今彼, as before.

**何時から and 何時まで** are about the hour now (`beginsWithHourAndParticle`): なんじから is first and いつから second, and 何時まで is 何時 and まで, as the
dictionary has no なんじまで. In Tatoeba's index 何時から is なんじから in 13 of 15 places and 何時まで なんじまで in 6, いつまで in 1 and not told in 3. いつ stays
in 何時までも, 何時まで経っても, 何時まで待っても, 何時からか and 何時からともなく. 何時まで続くの, 何時まで寝てるんだ and
何時から好きだったの are なんじ too, and wrong. So are two places in the books, 何時から江戸へ and 何時までお芝居を.
**何時ごろ and 何時頃 ask the hour too** (`asksTheHour`), in all 19 places of Tatoeba and the books but one, where the book prints いつごろ over it. いつごろ stays in 何時頃からか, 何時頃建てられた and 何時頃の作品,
写真 and もの. Others that ask for a year are なんじ now and wrong, 何時頃から日本に伝わった and 結婚したのは何時頃, as the verb that tells them from 何時頃から雨が降る is not asked. **何時か** is なんじか where something
behind it says so, 何時か分かりますか, 何時か教えてください, 何時かな。 and 何時か？, or 今 in front, 今何時かなって, 今何時か教えて and 今が何時かも分からない, and else いつか, 何時か行きたい, 何時か分かる日 and 何時か忘れた夢. With them 31
places changed. Accepted: 何時か知りました, 何時か分からないほど昔 and 何時か教えてもらえる日 are なんじ in any sense.

**頃 behind a point in time is ごろ**, 三時頃, ３月頃, 2005年頃, 三ヶ月頃, 1980年代頃 and 中旬頃, as 後 is ご and 間 かん behind a length of it. It was ころ in all 139. Behind a name for a time, 正月頃 and 夕方頃, it is
still ころ, and a tap on 頃 alone answers ころ.

**五分間 is ごふん, ６月末 まつ and 10日付 づけ** (`countInPlace`, `readingBehindTime`), 101 places in Tatoeba and two sets of books, each read and each right now. In kanji 五分 is ごぶ by itself, 十分 じゅうぶん and 一分 いちぶ. They are minutes before 間, 前, 後, 以内, おき, ごと, 毎, 近く and 足らず,
between あと and で, だ, しか or の, and 五分 and 十分 before ほど and 程度 too. Not in 一分ほど減った, 十分|間に合う, 十分|後悔 and 十分|前もって, in あと四分の三, nor as a tenth of what stands in front, 打率三割五分前後 and 三十七度五分ほど. 末 behind a year or a month was すえ and is まつ, but 四月末日
and 三月末頃 are words, and 一月 is いちがつ before it and before 上旬, 中旬 and 下旬. 付 and 付け behind a day are づけ, and not in 10日付けたまま and 三日付け忘れた.

**Accepted:** a part that stands alone, 勝率は五分前後, 苗を二分間引く and 湯が一分近く減った, is minutes now, and so is 十分 as "enough" in 十分間を空けて, 十分ほどよく焼けた and 手をかけたあと十分だ. 三日付けはじめた in kana has づけ. **Still so:** あと五分！ and 五分間隔を守る stay ごぶ, 三分ほどたって さんぶん and 今度十分ほど待って じゅうぶん, as 度 is not asked for a number in front. 五分で着く, 五分も待った
and 徒歩五分の場所 are minutes since, see "Counts that a rarer word takes". 9日付けと書いた and 9日付けにて stay つけ. A tap on 十分 in 十分間 has じっぷん first, as the dictionary does, and the page じゅっぷん.

**A number takes no kanji of a few words behind it for its own** (`NUMBERED_WORD` in `counts.ts`), 2部 of 2部屋, 4大 of 4大会, 二世 of 二世帯, 三種 of 三種目 and 4分 of 4分野, 21 places. The words are named, as 2部構成 and
三年生 are right, and so is what goes on behind them: 四大|会計事務所, 一部|屋根, 九大|学長, 一言|語った, 三大|学会 and 二世|代表 stay cut there. That list can't be complete, and what it misses is cut behind the
number: 九大学院 and 三分野辺 are two such. On the page 一部屋 and 二部屋 are ひと and ふた, 4 and 7 before such a word よん and なな, 数 すう and 何 なん, but なに in 何大学 and 何大陸; a tap on the number
lists its readings as before. Accepted: 二種目の薬, the second kind, is に + しゅもく, and 九大学内 and 一部隊長 are cut behind the number.

**時限, 方面, 種族 and 大将 came from a count.** Every common word of two kanji that stands right behind a number in Tatoeba and two sets of books was looked up, in 5,274 lines. These four were cut wrongly in five places or more: ４時限 よじ and きり, 二方面 ふたかた and めん,
二種族 and 二大将. 24 places read otherwise now, all better. 四時限 is よじげん. 五時|限り and ３時|限定 stay cut, and 方面 and 大将 count only before の, を, は, が, に, へ, も, で, や, と, から, まで, a pause or the end, so 一方|面白い, 一方|面積, 一大|将棋 and 二大|将軍 stay too.

**Accepted:** 三方面が海だ and 一方面が割れた, where 面 is the word, have 方面 now, and 三時限って雨が降る 時限. 二方面だ, 二方面なら and 二方面作戦 are cut as before. **Left out**, as the texts have them cut twice at most: 2番|組, 3段|階, 7号|車 and 3教|科, and 三巻ください and 三巻くれた, which still have 巻く and are in no text.

**Rejected:**

- **The same for common words.** It mends 86 places of Tatoeba and breaks 330: 昨日|食べた has 日食, 仕事|がある 事がある, 正午|前 午前, 彼女|のこと 女のこ and 来週|休み 週休. For
  words with 今 alone it is 9 to 6. A cutter longer than the word, 日曜日 for 毎日, is no better, 10 to 107. **今晩ご飯, 今夏休み and 今期間限定 stay so**: 今晩, 今夏 and 今期
  are common, and none of the three phrases is in a text here.
- **Any common word over the end, though it is cut itself**, 302 mended and 203 broken, where the rule had 299 and 98 before its exceptions.
- **To tell 赤紫色 and 東大卒 from 今彼女** by the length of the parts, by what is left behind or by their level. Nothing does, and there is no list of
  words for it.

### 朝食べた is a morning and a verb

Speech leaves the particle out, and then a common word appears where there is none: 朝食べた was ちょうしょく on the page and by tap, 頭痛い ずつう, お金持ってる かねもち and 先行ってて せんこう
(JTN-243). A rule for every common word was counted first. In all of Tatoeba and three sets of books (339,044 lines) a clear form of a verb or adjective begins inside a word of kanji in 1,651 places that the page
does not join. Most are 仕事|がある and 奥様|に. Without those that go on with a particle, する, って and the like 476 are left, and about 40 of them are two words. The others are 以来|ずっと, 理解|いただく, 絶対|うまく,
新聞|くらい, 反対|って and old spellings, 通過ぎた とおりすぎた, which are wrong either way.

So **the words are named, each with the endings of its verb** (`noun-before-verb.ts`). They can be listed: of the common words 1,411 begin with an everyday noun and end in the kanji of a common verb. That list and some
900 phrases of speech were read, and these are said so: 朝食, 昼食, 夕食, 晩食, 夜食, 肉食, 草食, 外食; 頭痛, 腹痛, 腰痛; 外出, 外見, 外遊; 私見, 私大; 先行, 夜行, 奥行; 中立, 夜空, 体重, 体温, 肉薄, 前進, 先進; 本書, 文書, 図書; 頭上, 手動, 手足, 声明, 首長, 水洗,
川下; and the nouns that are short of their last kana, 歯磨, 金持, 面持, 子持, 爪切, 手洗, 缶切, 魚釣, 物置 and 中入.

- **What follows is read to the end of the kana**, or to a word such as から and だろう, `PLAIN`. Whether a verb can begin there is not enough: 重い in 体重|いったん, 食おう in 朝食|おうちで, 出た in 外出|たのしかった and 書いた
  in 本書|いただく all are forms of common verbs. The first version asked only that and had each of them cut.
- **って mostly quotes the noun**, 先行って|いつ, 手洗って|大事, 外食って|やっぱり and お金持って|感じ. It is the verb's only before a word that goes on with a て, each named to its end (`BEHIND_TTE`): 先|行って待つ, 先|行ってください, お金|持ってる,
  but not 先行って|来週. At the end of a sentence it is the verb's too, 手|洗って。, and before a comma or ない with nouns that are written otherwise alone, 手|洗って、 but 先行って、. In the texts って、 follows a noun far oftener than a verb.
- **値引 is not named**, as 値引く is a verb itself and ねび is right in 値引いて.
- **年生まれ** is 年 and 生まれ, 三年|生まれ and 何年|生まれ, and **元来た** is 元|来た before a kanji only, 元|来た道, as 元来|たいへん and 元来|ただの石 have the word.
- **Page, tap and drag ask the same function**, which sees only the word and the text behind it. So names, old kanji (晝食べた) and a number in front make no difference. Where markup splits the verb, 朝食<b>べた</b>, the noun gives way too, but 食 is しょく there, as it is without 朝. A drag over 頭 in 頭痛い answers 頭, and one over
  頭痛 still 頭痛. It asks the dictionary nothing: a tap makes 126.3 queries and a drag 112.6 as before, and the times do not differ.

In the texts 42 places change on the page, 35 of them in Tatoeba, and 100 of the 8,100 taps on these words and right behind them. Each was read and each is better. 1,083 phrases with the nouns themselves, 朝食おいしい, 体重いっきに増えた and 頭痛くらい, answer on
the page, by tap and by drag as they did before, and 353 with the verb are two words in each of the three, but for a drag over 溫 in 體溫めて, which finds nothing, as before. Both lists are in `noun-before-verb.test.ts`. Texts were asked too, as a list shows only what somebody thought of: the
kana behind other nouns, 154,292 endings, were set behind 22 of the words, and the kana behind words in katakana and quotations, 5,555, behind 14 of them and って behind five. That found 外出|なさいます, 本書|いただけます, 外食|ってからかう,
夜空|くたびれて and 中立|とうとう.

**Accepted:** some phrases can be either, and have the verb now. 手洗って、, 爪切ってない？ and 先行って。 can name the noun, 朝食ってない can ask for the breakfast and 先行って来た？ for the letter, 手洗っていいですか can ask whether it is good, 頭痛そう and 体重すぎる are
taken for 痛そう and 重すぎる, 前進め is the command, 先行ってます is 行っています, and 三年生まれに見る is 三年|生まれ.

**Rare, right before and wrong now:** って before a word that begins with て, 昼食っててきとうに, and a few words right behind the noun, 体重いとも簡単に and 外見てっきり. Of 12 such words none stands so in the texts.

**Still so:** 外出ない and 外見ない have the noun, as the noun with ない is said too, and so have 外出すぎる, 外出なさい and 外出そう. 先行って、待ってて and 先行ってない have 先行, as behind nouns written so alone 、 and ない mostly follow the noun. 上着て, 水着て, 下見て, 国立って, 次回して and 右折れて are joined, as is any word that is not named.

### A particle does not begin a word that the next character knows better

A tap on か of どうすればいいのかわからない answered かわ 川, and one on わ, the next character, わからない (JTN-229). So it was with は of
はとても 鳩, が of がわかった 側 and も of もなかった 最中, and since the drags ask the tap, a drag cut the same words.

In 4,000 Tatoeba sentences 583 taps answered a word that a tap further in it cuts into and reaches past. The later
word was right by the index in 338 and the earlier in 94. Behind a particle of one kana it was 248 against 11. So:

- **If the answer begins with の, が, を, に, は, へ, と, も, や, か or で** and the tap is on it, the next character is asked
  (`particleBeforeWord`). If a word begins there and reaches further, the particle is the answer, alone.
- **Not where a sentence begins**, or behind a pause or an opening quote, as only the と of a quotation stands there:
  とても良い天気だ is とても. This changes no tap in the 4,000 sentences or in Bocchan, and in all of Tatoeba it mends 10 and gives up
  2, とし 都市 for と in 、としばしば指摘される and とき in 、ときっぱり言った. だめだ…とおもった has とお 十 as before.
- あなたは stays, as た of it is あなた to a tap. はい, はな and から stay where no longer word begins behind the は or か.
- **It ends.** The next character is asked by `tapOnce`, which does not have this rule, so there is one tap more and
  never a third. A test has a row of particles where each begins a longer word than the one before.
- **Auto mode** chooses between word and name first, and by the answer as it was. After it, the name もなか would have
  won over the も of お金もなかった.

|                                                   | right before | right after | won | lost |
| ------------------------------------------------- | ------------ | ----------- | --- | ---- |
| `yarn sweep:tatoeba`, 33,700 taps                 | 27,979       | 28,125      | 147 | 1    |
| Taps in 4,000 sentences, those among them, 67,758 | 56,273       | 56,539      | 277 | 11   |
| The same 4,000 dragged whole, 31,542 words        | 26,415       | 26,882      | 506 | 39   |
| 3,830 drags over 2 to 4 words, 11,395             | 9,580        | 9,757       | 188 | 11   |

The words that a drag cuts into go from 904 to 633, and from 233 to 155 in the short ones. Of the 250 sentences with
わからない behind か 179 have 分かる, where 50 had. In Bocchan 124 of 37,411 taps change, 121 in auto mode, and none becomes
another name. A drag changes in 121 places there and in 196 in the six stories. All were read.
`yarn check:tap-consistency`: 98.3%, 100 pairs, from 98.2% and 111. The furigana is the same.

**Speed**, in Node: a tap takes 4.2 ms at the median where it took 4.1, and the 4% that ask the next character 6.2 for 4.5.
A sentence is dragged in 18 ms as before, and 1,000 characters in 545 for 534. No drag of 106,727, among them one from every
character to every other in 500 sentences, asked more than 1.9 taps for a character.

**Accepted, by name.** The counts are taps in all 152,571 Tatoeba sentences that have an index, unless it says otherwise:

- のだ before そうだ, ろうか and けど is の. In a drag のだそうだ is の, だそう 出す and だ, and のだけれど has 抱く: 3 of 60,000 sentences, and のだけど 3.
- には is に, the most frequent of all, 54 of 119 in 60,000 sentences: before はなれない, はもってこい, いろいろ, どうしても,
  まったく and たいてい. The next word mostly survives, but not 大抵 in 夏にはたいてい.
- とき is と, 36: before いつも and いくら, behind it がくる, and in ときちょうど 基調, ときよく 清い and ときのこと 茸.
- のに is の, 14, のにたくさん and 私のに似ている. でも is で, 11, でもやって 催合う and でもめったに. もう 6, ので 6, から 5 and もし 1 are cut the
  same way, and にも before もう.
- やろうとする is や and ろうとする 漏斗 "funnel", 9. やすいように is や and 水曜 "Wednesday", 2, and でたばかり で and 謀る, 2.
- とても before 良い is と, and ても良い the next, 5: 発音がとても良い. At the start of a sentence it is whole.
- はいって behind が, 山嵐がはいって来た, is は and いって来た. か月 in 6か月間 is か.
- **Nouns in kana before a particle, inside a sentence**: 赤いはこのなか has は and このなか, 私のへやにある へ and 野にある, 行くときがある と and
  気がある. Of 943 easy words before 22 endings, behind その, 215 taps of 18,417 are lost, in 98 words. Tatoeba has none, as it
  writes them in kanji, but books for children have them, as へやじゅう with 野獣 "wild beast".

**Not mended:** 彼はいつも and 私はとても疲れた, where the next character too says はい and はと. 運動をすると and なの.

**Rejected:**

- **The same for every word, not only behind a particle.** 519 words stay cut, but 134 taps are lost for 463 won: 行かなければ
  before ならない, お母さん before と, 満タン before に. Part of what more it wins is その事 in
  その事故 and the like, mended since, see "A phrase does not begin or end inside a word of kanji".
- **The best answer that ends with the particle**, not the particle itself. It gave 谷 for に in 持ちだったに and とは in ことは.

### A word that opens a sentence is not cut short

2026-12-31, JTN-245. へえ answered へ, やあ や, しばし 芝 and もうすぐ 申す, at every start of a sentence. A common word scores 120
more, and one more kana only 70. So a rare word loses to each common one that is a kana shorter: へえ 265 to へ 315, もうすぐ 405
to もうす 455. それは and それ have the same shape, 335 to 385, and there the shorter one is right.

Where a sentence begins no particle can stand, nor the end of a word. So there (`SENTENCE_START`: nothing before it, a space or
line break, 。, ！, ？ or an opening bracket), of two answers in kana that begin alike, the shorter does not win (`cutsWordAtStart`):

- **if it is a particle of one kana**, but と, which a quotation has in front of it: 今日は！　とすぼめた is not 賭す, or
- **if what it leaves over is no such particle**: ぐ of もうすぐ. それは leaves は, so it stays それ.
- **or if the longer is an adverb, a conjunction or a cry and the shorter no pronoun** (`isMoreThanItsFront`): あんなに, あとで, さては and
  なあに, whatever they leave. それは, それも and なにを are tagged so as well, and stay それ and なに. Over a plain noun there is more to ask, see below.
- **Unless the next word reaches further**, a common one, inflected or not: もう|これ and もう|こわくない are not 猛虎. Words that are
  several in kana count too, また|なのか is not またな. What runs into katakana does not: あジ of やあジョン is no 味. That
  won 3 first words of 20,452 and lost none.
- **Nor does one more kana win over この, その, あの and どの**: この|子 is not 海鼠子, この|ご婦人 not この期 and その|うなり声 not 嗉嚢.

Words with a kanji and inflected forms are not touched, so counts and その事故 are as before. As one word ひどい風 is ひどい風邪, and
できましたら no form of 出来る.

**へエ and ちょッと** were refused for another reason. No span could run from hiragana into katakana, or はイ of はイエス and にキ of にキリスト would
be words. But that is the front of a loanword, with more katakana or a single ・ behind it. A vowel, a small ァィゥェォッャュョ or ン that stands alone is mostly
there for stress, and may be in a word now, anywhere in a sentence. In the books へエ is most of them, then まア, さア, ちょッと and じゃア.

Against `master` with JTN-192 in it:

| taps, right entry first                             | before |  after | won | lost |
| --------------------------------------------------- | -----: | -----: | --: | ---: |
| Tatoeba, the first word of 20,452 sentences in kana | 19,043 | 19,123 |  85 |    5 |
| the same in auto mode                               | 18,872 | 18,952 |  85 |    5 |
| Tatoeba, every tap in 2,000 sentences, 33,730       | 28,505 | 28,504 |   1 |    2 |
| 10,223 other first words                            |  9,547 |  9,577 |  35 |    5 |
| 15,081 first words, their sentences all in kana     | 13,434 | 13,470 |  45 |    9 |
| 2,547 sentences in kana dragged whole, 19,894 words | 16,916 | 16,918 |   2 |    0 |

It is a matter of books more than of modern sentences. Of the 39,550 different first words of the paragraphs in the 147 books, 928
change. Read from each part, 100 at random, of which one no longer changes since:

| changed in the books              | better | wrong before and after | worse |
| --------------------------------- | -----: | ---------------------: | ----: |
| the first word, by the first rule |     61 |                     38 |     1 |
| around a katakana alone           |     87 |                      9 |     4 |

In Bocchan 29 of 37,411 taps change, in auto mode too: 26 are better, そんなら, そりゃ and イナゴ, and 3 were wrong before as well. A tap
takes 2% longer, and up to 6% on a first word.

**Accepted, by name:**

- いいよ, いいぞ, これぞ, そうだね, ほらね, ねね, そんなん and おまえら are one word, where the index has いい, これ, そうだ, ほら, ね, そんな and おまえ.
- わがこゝに is 我が子, いいこだね いい子 and おてを in kana お手. アーッ is one word, where it was アー.
- でかと, にかと and のかと at a start have で, に and の, as かと of the closed list reaches further. They had 刑事, 二価 and のか. No text
  measured begins so.
- オカミがこう云うと keeps 丘, as ミがこう is read as 磨こう, and かのいたく喜びて keeps か.
- **だつて** in old books is 駄津, a fish, where it was だ. つ for っ is not read as such by any tap.
- More words of old kana go from one wrong answer to another: さう 候, ゆふ 油布, やう 夜雨. So do foreign names: リーロフ, ダニエル.
- A katakana that is a label or a name of itself: 答えはイです has はい, 答えはウです 這う and 空欄にイを 二位. So has レトリバーはイく 俳句.
- Around a katakana alone: ンだ in 云ふンだ is 札 with the ふ, 家にアいねえ has 似合い, ただイといった 多大 and 謂わッして わっ.

**Not mended:** a kanji alone, 木下, and forms such as しかり are other questions. ようやくやんだ
has くやんだ, which begins in the word before and not at a start.

**Rejected:**

- **An adverb, a conjunction or a cry wins over a pronoun too.** それは and これは lost 791 first words of Tatoeba and won 2.
- **Only words that belong in kana may win.** 72 won and 13 lost for 83 and 6: オウム and いかだ are lost.
- **Only a next word that belongs in kana stops it.** 85 won and 23 lost: うわさ, お金.
- **Only a next word in its dictionary form stops it.** もうこわくない had 猛虎, よくきこえない 翌期 and なんていったの 南庭.
- **Inflected forms may win.** しぐれて and ひるみ were won in the books, but できましたら became てく.
- **この and その as any other word.** It won nothing, and in sentences all in kana it lost 70: そのき, このこ, そのひ.
- **ツ among the katakana for stress.** Old books write it for っ: なツて had 夏 and だツた 川獺.

#### An adverb, a conjunction or a cry may leave a particle

JTN-248. あんなに answered あんな, あとで あと, and さては, よもや and ちと were cut too. The rule was tried and rejected before, on 5,782 first
words with 13 won and 18 lost, and later on 13,614 with 18 and 10. Those counts let a word win over any other. Nearly all that is lost
has a pronoun in front, それは, これは, それも, それと and なにを, and ここに and それを are not taken as one word since JTN-192. かわいそうに and いっしょに, which
were counted as lost, are entries of their own, 可哀想に and 一緒に.

So it does not win over a pronoun. Over a plain noun it wins if the dictionary marks it as common or as usually in kana, しまいに and たかが, or if it
is a cry with a mark or nothing behind it, ははは！. Without that ははは元気です, 母は in kana, was laughter, なべに 鍋に "as well as" and くすりと 薬と
a chuckle. Tatoeba and the books write these with kanji, so no count showed it; the reviewer's own sentences did. なんだと and いいか need the
mark too, for なんだと思う. ふつうに and じゆうに win, as 普通 and 自由 are adjectives with な, and さくや 昨夜, as さく is a verb. With さん behind it さくや is a name.

Every first word in kana that can change, in automatic mode, and in word mode the same:

| first words that change    | the longer is right | index has the shorter | worse |
| -------------------------- | ------------------: | --------------------: | ----: |
| Tatoeba, 154,000 sentences |                  96 |                    11 |     0 |
| the books, read by word    |           about 316 |                       |     3 |

The 11 are good either way, 7 of them いっしょに. Among the sentences without an index ばかに in ばかにばかって言われたくねえよ is worse. In the changed sentences no other tap changes but one, か of
あんなに|かかと, which had なにか, and one drag over the same words, which is better.

- **Accepted, by name:** うんと in うんと云った is "a lot", and ただに会ったことがない has 唯に. In kana ばかに見える is "awfully", はたと 旗と "suddenly", ちと 血と
  "a little" and たかがとぶ 鷹が "only", しまいに 姉妹に "in the end", and a name しずか or はるか with に is the adverb. ははは with a comma or a
  space behind it is laughter, though it may be 母は in a book for children. むくと has "abruptly" and not 剥くと.
- **Not mended:** こころみに, てんで, たんと, あわや, つぎに, ためしに and ガチで are cut as before, as they look like なべに to the
  dictionary. With the first words of Tatoeba put in kana つぎに is the most of them. いまも is whole since 今 goes before 居間, see "Nouns in kana that score the same".
- **Not taken:** what is a particle as well, ものを and ほどに.

### A verb on a stem lends its class

A tap in それはひどすぎたと思う answered 火, 途 and 過ぎる (JTN-226). It inflects a word only if its tags name a class that inflects, and
酷すぎる is tagged `adj-pn`, which says where it stands. 1,880 entries are like this and end as a verb or an adjective can. Letting
them all inflect matches 580,000 places in Tatoeba and the books, かった as かく 斯く and まして as まする, nearly all of it noise.

What the wanted words share is their end, a verb that only follows a stem. So an entry whose tags are only `adj-f`, `adj-pn`,
`exp`, `vz` or `v2a-s` inflects as its last verb (`inflectsAsItsLastVerb`), which reaches 93 entries:

- **すぎる and 得る**, as an ichidan verb: 早過ぎる, 酷すぎる, なし得る, 変わり得る and し得る.
- **ずる**, 88 of them, in the form of 信ずれば only. The others belong to 信じる. With all of them 残雪なおうずたかし had 応ずる.

Every place where such a form can stand was tapped before and after, in all of Tatoeba, Bocchan, the six stories and a
large Aozora sample, 405,672 sentences: 146 taps change, all were read, and four are no better. Nothing changes in the 4,000
sentences, on taps or in drags, nor in Bocchan, and the furigana and the marking do not ask this.

**Accepted, by name:**

- 変ずる in 豹変ずれば, where it was 豹変, and し得る in 洩《もら》し得た, 贏《あま》し得たる and 外《はず》し得た, where it was し. The し is of もらす, あます and はずす.
- **A verb in す written in kana before 得る**: みなし得ない, もてなし得ない and こなし得た have なし得る on a tap on なし, where they had 見なす, もてなす
  and 熟す, and はたし得なかった and ゆるし得なかった し得る. A tap on とみなし得る did so already. The few in the 405,672 sentences,
  はたし得て, もたらし得る and 言いだし得ず, do not change, but formal prose writes みなす like this. A guard for the kana in front would lose それはなし得ない.
- 早過ぎる in 素早すぎた and 酷すぎる in 極悪非道すぎた, as in 素早すぎる before.

**Rejected:**

- **`adj-f` and `adj-pn` as `exp`, without a class.** 15 taps are lost and none won in the 4,000 sentences: そう言って became one word
  in そう言ってくれ, 間にあります too, and 全然なかった had 然る.
- **The same for words of four characters or more.** That keeps out 然る, but そう言う and 間にある have four as 酷すぎる has, and
  14 of the 15 are still lost. The length does not tell them apart, the last verb does: 言う and ある are words of their own there.
- **A class for `vz` and `v2a-s` in `posTagsToTypeMask`.** The marking of saved words asks that too, and has none for them on purpose.

### The potential of an ichidan verb without the ら

食べれない, 借りれます and 信じれない were tapped as 食べ, 増す and 焦れる (JTN-235). The table had れる for る of godan verbs only,
切れる of 切る. Tatoeba has such a form 109 times in 249,030 sentences, not counting 出れない and other verbs of one kanji, those
in kana only, and those with an entry of their own as 寝れない. Of the 552 taps on them 178 were right, and on two forms every
tap was. It has the rule for ichidan verbs now, and 541 are right, on 105 forms every tap.

- **It is a guess**, which only speaks where nothing else reads the same characters: 呆れる, 入れる, 寝れる and 見れる are words of their own.
  It is so beside the godan rule too. That comes to 食べる as well, as a verb it is not, and is no reason to call the other sure.
- **In kana the stem must end as やめ does, in the え row.** All that it found for one in the い row was wrong: いきれる 熱れる and かばいきれない as
  生きる, とじれながら as 綴じる, ひねっこびれた as 媚びる. And a saved 飽きる was marked in some 40 あきれた.
- **A second potential is a guess as well.** 開けれない was a potential of 開ける, itself a potential of 開く, and 止めれない one of 止む. Skipping
  it split 歩けれない and 泳げれる, which are said for 歩けない and 泳げる and are not in the texts here; a review found that.
- **Not in a bare れ**, which is mostly of another word: 獲れ is a form of 獲る とる, and こそよけれ of よい.

The special case that the furigana had for this, in `takesEnding`, is gone.

Every place in Tatoeba, Bocchan, the six stories and the Aozora sample where the stem of an ichidan verb stands before れ was
compared, 8,664 places with 63,278 taps. 618 taps change, in 125 sentences, and all were read. In the 4,000 sentences 7 taps and
a drag are won, 支えれなかった, and none is lost. In Bocchan nothing changes. The furigana of 6,760 pieces round those places is the
same. A saved 寝る, 見る or 食べる is now marked in 寝れない, 見れます and 食べれない.

**Accepted, by name:**

- 寝れなくて, 寝れなく and 着れなく are 寝る and 着る, and were 寝れる and 着れる: 18 taps in 4 sentences. 寝れない keeps 寝れる. なくて and なく are guesses
  themselves, so nothing prefers the entry there.
- 居れない is 居る いる, and was 居る おる: 4 taps in one place.
- 出きれない, of 出切る, is 出来る on all five characters, and was on two.
- 食べれそうにない is still 食べ and そうにない, with no answer on the れ, 3 places, and so would 食べれすぎる be. The rule for a bare れ wins them, but prints え over 獲れ, とれ, and marks 白ける in 面白けれ.
- A second potential loses to another verb that has the form without a guess: 温まれれない is 温む, 引っかかれれない 引っかく and いけれない 生ける,
  and were 温まる, 引っかかる and 行く. The furigana of 温まれれない is ぬる with it. None is in the texts here.
- A saved 変える is marked in かえれる where that is 帰れる, 2 places, and a saved 廻る みる in 馳け廻れる.

**Rejected:**

- **The rule as no guess.** 1,142 taps change, and many for the worse: あきれた as 飽きる, ひきいれて as 率いる, 寝れない as 寝る.
- **Stems with a kanji only.** That finds nothing wrong either, but loses やめれない, あげれる, とめれる, つけれる and かけれる, 8 places.
- **A guess marks only what nothing else reads**, in `bookmarks.ts`. It keeps 飽きる out of あきれた, but also a saved 思う out of 思わぬ.

### 話している is 話す, and not 話 with する

Any noun can stand before する, so 話している was 話 with する on a tap and in a drag (JTN-235), 出している 出, みなしている 皆 and 許している 許り.
Both readings undo as many endings, and nothing asked whether 話 is listed with する. Of 32 endings tried on seven such verbs only
ている and てる change.

`inOrderOfUse` leaves the noun out now where it is not listed with する and the same characters are as near a form of a
**common** verb. It asks `withoutImpossibleForms`, as the furigana does.

- **Common**, so that こうしている stays 斯う and is not 抗す.
- **A particle is no such noun**: 落ちたりもしている is も and している, and not 燃やす. Nor are もう and また, adverbs that are usually
  in kana: もうしてる would be 申す and またしている 待たす. None of the texts has them, a review found them.
- **As near**: 仲良くしよう stays 仲良く, and よくできている 良く. 勉強している is untouched, 勉強 is listed with する.

Every place in Tatoeba, Bocchan, the six stories and the Aozora sample was compared where a noun not listed with する and
する are also a form of a common verb, 65,020 places with 266,977 taps. 1,824 taps change, in 362 sentences, 話している and 話してる in half
of them, and every sentence was read. In 5 a right answer is lost, see below. In the 4,000 sentences 15 taps and 3 drags are won and none is lost. In Bocchan
16 taps change, 話している, 暮している and はらしている. The gate is the same, 98.3%, and so is the furigana. The marks do not ask this
and had 話す already.

**Accepted, by name:**

- **何の話してるの is 話す, and was right with 話**, as を is left out in speech: 何の話してる twice, 何のお話してる, どんな話してる and アニメの話してる, 5 of
  the 185 places with 話している or 話してる. What stands in front is not asked, and 何の話してた was 話す before.
- 立直している is 立て直す, and was 立直 リーチ. It is not in the texts.

**Still wrong, as before, with another word:**

- はらしている in 瞼をはらしている is 晴らす, and was 原. 腫らす is meant and comes second.
- 熟している of an apple and of grapes is 熟す こなす, and was the noun 熟. 熟す じゅくす comes second.
- うつしている of a shadow is 写す, and was 鬱. 映す comes third. 投げ下している is 下す くだす, and was 下. おろす comes second.
- としている in あおあおとしている is part of 落とす, and was of 音. 硬《こわ》ばらしている is ばらす, and was 薔薇.
- 合している of troops, がっしている, is 合わす, and was 合い.
- ましている stays 摩する, since ま is an adverb in kana as well: 速さをましている, and 醒《さ》ましている, cut by the brackets of its reading.
- 手を翳して and 祝して keep a noun, as 翳す and 祝す are not common.

### A phrase does not begin or end inside a word of kanji

A tap in 鉛筆を置いて answered 筆を置く "to stop writing", in 電話をする 話をする, in 日本の 本の and in その事故 その事 (JTN-191). The
longest match wins, and a word cut in two costs it 140 points where each character is worth 100. The furigana
takes the longest match as well and printed そのて and かみ over その手紙, and そのこと and ふる over その事故.

Before the change, in 25,404 indexed Tatoeba sentences: 1,441 taps on a phrase that begins inside a word of two kanji
or more, 625 on one kanji and a particle, 分の in 自分の, and 521 on one that ends inside a word.

`cutsKanjiWord` in `kanji-word.ts` says whether a phrase is such a piece, and the taps, the drags and the furigana all ask it.
A phrase has more than kanji in it, so 国民 in 日本国民 is never asked about:

- **A common word lies across the edge and reaches the end of the kanji**, 鉛筆 in 鉛筆を, or another word. So 生活を送る stays in
  大学生活を送る, though 大学生 is a word, as 活 alone is none.
- **No earlier word ends at the edge**: 今日|気がつく, 毎日|手を洗う, 先日|本を読む though 日本 is a word, その時|計画 though 時計 is.
- **No verb or adjective begins at the edge**: お昼|食べた though 昼食 is a word, お腹|痛い, 頭|痛い, 夜|行った and 一ヶ月|経った. Its kana show it.
  A stem and an imperative show nothing, 通行止め, nor do verbs in す, 実験した, nor kana that a noun has as well, 必死に and 慎重さ. Where the
  whole is a verb, 流行って, the edge is no edge.
- **A count is left alone** at its end: 7日 in 7日付け, 第1回 in 第1回目, 数ヶ月 in 数ヶ月間.
- **A refused phrase tells where the particle is.** 気がよい in 天気がよい is 気, が and よい, so only a particle or an expression may
  begin at the が, not 通い, nor 違い at the ち of 気持ちがいい. について and として are expressions. This mends 担う in 元気になった too.
- **Not where the kana belong to a word**: 月はじめ is refused in 三月はじめ as well, and is spelled 月初め too, so はじめ may begin there.
  Without this, for one release, a tap on はじめ gave a name, and a drag は, じ and め. As it is with はやく in 翌朝はやく, ごはん in
  毎朝ごはん and ども in 若者ども. A は, に, へ or を with one kana behind it at most stays a particle, and の, が, と, で and も always do, see below.

|                                                     | won    | lost |
| --------------------------------------------------- | ------ | ---- |
| Taps in all 152,364 indexed Tatoeba sentences       | 11,413 | 35   |
| Taps in the 4,000 sentences, 67,758                 | 271    | 0    |
| The same dragged whole, and drags over 2 to 4 words | 126    | 2    |

The 2 are 歌手 in ある人気歌手, which is 人気歌手 now, a word of the dictionary. Another 1,343 taps have neither answer in the index, mostly
as it has the word otherwise: 簡単に, 天気が良ければ and 元気になった. In Bocchan 159 taps change, in 77 places. In every second line of Bocchan,
the stories and the Aozora sample, 78,324 of 156,642, it is 6,697 taps. The furigana changes in 1,786 of 249,030 Tatoeba sentences, in 12 lines
of Bocchan and in 1,109 of 155,372 of the stories and the sample.

**What was read:** every lost tap, all of Bocchan, and the taps without a judgement and those in the books by their groups, old answer
and new. The furigana was read by its readings, and a review still found お昼食べた as 昼食 among them. The taps that the index calls right
were counted and sampled, not read one by one.

Of the 8,127 that it does not judge 200 were drawn at random and read. 179 are right and 21 wrong. In 15 of those the old answer was wrong
too, mostly with the right piece of text now and another word of the same sound: つきません in 電気がつきません is 吐く, なく in 仕事がなく 泣く. In 6 the
old answer was nearer: 命がけ in 生命がけ is け 家 now, 先き in 爪先き き 気, さがし in 貸家さがし し, 手を支える つかえる in 両手を支えて 支える ささえる, and ある人 and
ある日 in ある人物 and ある日曜日 have 有る, not 或る.
はやく in 翌朝はやく was passed as right there and was 焼く. It is mended with はじめ.

The mend for はじめ was measured on its own, and **partly on a sample**. Phrases with such a second spelling that stand whole behind
another kanji were tried in all 152,364 sentences and all of the 156,642 lines, and inflected ones in 53 of 100 parts of the sentences
and 21 of 160 of the lines, a part being every 100th or 160th. Those with only a が or で near their kanji were left out of the first of
these, and a review found two lines more there, 説明しがたい with し難い now, for が. Otherwise 78 taps change, in 30 lines of the books, and none in
Tatoeba. All were read, and the drag over each: ども in 24, はじめ and はじめて in 23, はやく, にくい, はずれ, さがし. None is worse. まとい in 手足まとい is 待つ,
where it had no answer or と and 胃. In 夜明けがた the が is けが 怪我 and was が, and the た is がた 型 and was 多. Neither was right before.
The runs had wider forms of the rule, and the last one changes fewer places.

**Speed**, in Node: a tap makes 74.9 queries for 74.4 and takes 3.0 ms at the median for 2.9. The dictionary is only asked where a
phrase begins or ends between two kanji.

**Accepted, by name:**

- **The word across the edge is not the one that is meant**: 万が一気が変わったら has 一気, 日の出前に 出前, 焼き肉屋 肉屋, 声高らかに 声高, and 30分立ち話 分立.
  In the furigana 日の出前 as well, 天の河原, and お前 before 提灯, 方 and 頭 as 前提, 前方 and 前頭, one place each. あの人気に入った has 人気, and
  お昼食べ損ねる 昼食, as the stem 食べ shows nothing.
- **お before a noun and a stem or an adjective that a noun goes on with**: お昼食べに行く is 昼食, お腹痛すぎる and お腹痛がる 腹痛, and お前
  gives way to 前後ろ, 前払 and 前進 before 後ろ, 払え and 進め. None of these is in Tatoeba.
- **A phrase whose noun is the end of a compound.** The compound and the verb are answered, not the phrase: 第一歩を踏み出した, 身体を壊す,
  成功を焦る, 入学試験を受けます, 交通事故にあった, 携帯電話をかける, 結婚式を挙げる, 両手を合わせる.
- **A particle before a word, where a rarer phrase has the same kana**: 名前はなおみです has 鼻緒, from 前鼻緒, 最後はいちばん and 午後はいちばん 配置, from
  後背地, 最後はいい and 午後はいい 廃位, from 後背位, 後半はちょうど 波長, from 半波長, 右手にもつ 荷物, from 手荷物, 父親にちかい 二値, from 親日家, and rarely others of
  the kind, 結核はいきなり and 順序にだんだん. Two reviews made them up, and none is in the texts here, 1,645 places of Tatoeba and the books where it could
  be. Whether the phrase is common does not tell them apart: 朝早く and 来難い are not either.
- 他人がましい is 他人, が and まし, and was 人がましい. 抵抗しがたい is し and が, and was 抗しがたい. The dictionary has neither whole.
- は in ディーラーはこの中古 is 箱, once この中 is refused in 中古, and が in ことがよい人間 通い, once よい人 is.

**Not mended:** a cut between words of kanji only, 今人気 as 今人, until JTN-261, and a word that begins in the kana end of another, くま in 夜遅くまで.

**Rejected:**

- **`spanCutsAWord` as it is**, which any common word across the edge satisfies. In 12,702 sentences it wins 1,112 taps and loses 153, where
  the first form of this lost 5: 日記をつける behind 毎, 人気がある behind 日本, 生活を送る behind 大学.
- **Nothing longer than the particle at the particle.** について, として and にとって were lost, 80 taps.
- **All kana up to the particle**, however many. ずっと was lost in 1年間ずっと, 72 taps.
- **The same for の, が, と, で and も, and for は in two kana**, where the phrase has a second spelling. 年がい is 年甲斐, and 少年がいます had 害. 気のう 気嚢
  gave 能 in 空気のうごき, and 中とじ 中綴じ took the と of 連中とじゃ: の and と lost 10 taps in the texts read here and won none. A review found
  も and は, which these texts hardly have: 両親もとても had 下 from 親もと, 大雨もようやく 模様, and 意見はりっぱだ 梁 from 見はり. も costs お勝手もと, 2 taps.

### A verb with other kanji in front is itself

A tap on the end of 名前聞いた answered 居る, of 一日中働いた too, and of １曲歌おう 追う (JTN-192). A piece that begins between two kanji costs 140
points, so 聞いた lost to いた, which has no kanji. In the 4,000 sentences 27 of 231 taps on such a verb were wrong, and 184 of 9,036 on one with
no kanji in front.

`isVerbBehindKanji` lifts the charge where a common verb or adjective begins there and its form shows it, 聞いた and 遅く. It is
lifted from every reading of the piece, so その他多く is the noun 多く as 多く is alone. It stays where:

- **A longer verb or adjective ends with it**, 年老いた, 堅苦しく and 図抜けた, by any reading of the form. So 差出した, 見上げた and 打続いた are whole.
- **A common word ends with its kanji**, 不安 in 不安そう.
- **A word, common or not, is all the kanji there**, 九死 in 九死のうち and 感傷 in 感傷もうけて.
- **A longer word of the dictionary begins with it**, 毎朝出ていく, 決勝惜しくも and 二回来たる. It pays the charge, as it shows no form, and 出てい would win.
- **The form ends in さ before ん, ま or え, or in く before ん**: 相良さん is no 良さ, 左近さま no 近さ, 健太くん no 太く and 健太さえ no 太さ.
- **It ends in って and the text asks what that is** (`ASKS_WHAT_IT_IS`): 試食会って何？, 健太って誰. In 夕飯作って待つ and 今行って何する is a verb.

| Compared with `master`           | taps won | lost |
| -------------------------------- | -------: | ---: |
| 15,237 indexed Tatoeba sentences |       85 |    0 |
| The 4,000 sentences              |       24 |    0 |

Nothing else changes in the 15,237. In Bocchan and 9,790 lines of the books 103 taps change, and all were read: 101 are better, 二日立って, 四杯食おう and
何笑ってんの, and 慾得ずく is no better. Reading a first run found 相良さん, 九死のうち and 図抜けた, and a review 来たる, 出ていく and 健太くん.

**Accepted:** 目見れば, 相識った and 背高く are as before, as 目見, 相識 and 背高 are words. A verb that the dictionary does not have, 打沈んだ and 投込んだ, is cut before
its last kanji, as it was. って behind a name or such a noun can be of a verb where nothing asks,
会って in 試食会って楽しい and 太って in 健太って、, as it looks like 金払って. The question words are few, so
健太ってなんだ and 健太ってどう？ are 太って, and a verb before one is taken for a quotation, 友達作って誰と遊ぶ and 皆笑って何だか楽しい. And 上映会っていつだっけ
is 会ってい, as that form wins by its length.

**Rejected:** the charge before って where the kanji is a noun suffix as well, 会, 作 and 入. It mends 試食会って楽しい too, but loses 昨日会ってきた, 夕飯作って待つ
and 風呂入って寝る, which the texts here do not have. And no charge without the first two cases. 28 taps were won and 9 lost in the 4,000 sentences, 年老いた, 堅苦しく, 不安そう and その他多く.

Also rejected: two more exact lists of question words. Both won on sentences of their author and lost on those of a reviewer. One, where the question has to end, lost
健太って誰と付き合ってるの, 前髪切ってどう？ and 毎日走ってどれだけ痩せた. The other, with なんだ, 何歳 and 何かな, had 30 of 71 verbs right for 51, and lost 実家帰って何かない and
大学通って何歳で卒業. The text behind って does not tell 友達作って誰と from 健太って誰と.

### って behind a pronoun is って

A tap on これって何 answered 凝る, on それって 反る and on わたしって 知る, by って and mostly by the pronoun too, as これって passes for a form of a verb. Behind a kanji, 俺って
and 何って, it was right. `reachesIntoQuotedPronoun` refuses a span that begins before って and runs into it, where a pronoun in kana stands before って. The dictionary has no
entry of that shape, and of all its verbs only 操る has a stem that ends in one, あやつって, which is left out. Drags ask the same.

Of 363 places with one in all of Tatoeba and the books 360 change to って, and on 292 of the pronouns in front the tap changes to the pronoun. Of the other three one was right, and two are longer entries, って言う and ってことは. In これってきれい a tap on the て finds 適齢, which begins there. Verbs beside a pronoun, それ取って and ここ座って, are as before.

**Accepted:** what stands before the pronoun is not asked, so a verb with a kana in front that makes one of it is cut: 魚いっぱいつってきた is いつ and って. No text here
has one. 首どここってる is as before.

### こと before ない and ある is こと

Everyday speech leaves the particle out, 名前聞いたことない. A tap on its と, な or い answered 都内 (とない), on its こ 凧 or いたこ, and on the と of 聞いたことあります
とある (JTN-254). There are 637 places in Tatoeba and the books with こと, とこ, もの or もん between a verb and ない or ある.

| Both words right at 637 places        | before | with the three rules here | and names have to be seen, below |
| ------------------------------------- | -----: | ------------------------: | -------------------------------: |
| automatic mode, which the reader uses |    370 |                       462 |                              614 |
| word mode                             |    393 |                       615 |                              614 |

The one that word mode loses is いかしら out of ないかしら, 生かす, where 内科 had passed for ない.

- **とない, もんない and ないか are on the list `SEVERAL_WORDS_IN_KANA`**, as nobody writes 都内, 門内 or 内科 in kana. That is about half of it, and mends もっとない and 二度とない.
- **No span ends or begins inside こと or とこ** (`cutsNounBeforeNai`) where た or い is in front and ない or ある right behind. So ことに, ことば and ことになる are not asked.
- **No longer span begins on the と of こと** behind the other endings of a verb too, る, だ and な, 読んだことあります, and って, 忘れるってことあります.

What counts as ない and ある is a list of how their forms begin, `NAI_OR_ARU`. A review found あなたとこないだ行った店, すいすいとこなした, けいことなかよくなった and けいことあるいた cut without that, which no text here has.

In all texts 278 places change, and all were read: none is worse, and あの人見たことある is no better. Of 120 sentences that somebody wrote without knowing the rule 25 change,
and no tap is worse. The third case was added after they were judged, and mends one of them.

**たこ and names in いこ stay nouns where hardly a verb or adjective ends** (`NOUN_IN_KO`): た, かい, だい, まい and たい at the start, behind a mark or a particle, and あい, えい, けい, せい, てい,
めい and れい anywhere. たことは海の生き物だ, けいことは友達だ, かいことは虫だ. In 2,706 places with たこと and 971 with いこと before は, も, が, ない or ある in all texts, た and い never stand so. A noun behind an adjective is not told, 赤いたことは違う, and 重たい in kana and some dialect are taken for a noun, おもたいこともある and でけいことは. けいこ is 稽古 there, as in けいこは笑った, where the name had shown on its first letter.

**Accepted:** 寒いとこない is とこ and ない, also where it means 来ない, as kana does not tell. So are 連絡しないとこない and あなたとこなければよかった. So is こないだ before って and け, あなたとこないだって, and こなし where nothing or に, で, の or だ follows, すいすいとこなし、, as いいとこなし、 looks the same. And on the と of あんことあったかいお茶 a tap finds こと. A drag over とない alone, 二度[とない], finds 摂る before 都内, both wrong.

**Still wrong:** いもの and いとこ out of まずいものなし and かゆいとこ. ない can lose to a longer word, 乃至 in ないし, which is mostly written in kana, now on the し of 見たこともないし too, and 慰問 in ないもん, where a list entry only finds 芋 instead. In ないか the い and か find 以下.
And か finds 体 in 嘘をつかないからだ, as ら and だ did before: at 17 of the 33 places with ないからだ in all texts it was から. Of the 742 with ないから 125 lose 内科 for it.

**Rejected:** no form of とある at all. It is two entries, 或る before a noun and a verb, "it says". 掲示には「全席予約済み」とあった and some 25 places like it would be lost. And もの and もん in
the second case: they win nothing, and じゃがいものないカレー loses its じゃがいも.

### 知っとる is 知っている

2027-01-01, JTN-321. Old men in stories and people of western Japan say ～とる for ～ている: 知っとる, 決まっとる, 何しとる, 死んどる, 分かっとらん, 思うとった, 待っとって. No rule knew it. Behind 食べ, 見え and
忘れ the verb was right, and とる was 取る. Everywhere else a tap gave 知 ち, 決 けつ and 持 じ, a name for 読 and 聞, nothing for 困っとる, 湿る "damp" for しとる, 看取る for 見とる and 寝取る for 寝とる.

**How often.** とる, とら, とっ, とり and the like with ど stand 5,435 times in Tatoeba and nearly all are other words, ほとんど, とって and どんな. 11 are this form, and 13 in 100 books, 3.9 million letters. So 106 more
texts were taken, by writers with such people, 2.5 million letters with 703 places. 613 of them are in one novel, 花と龍 by Hino Ashihei, whose people are from Kyushu, and 90 in 26 texts of others. So it is rare in
most books, and on every page of some. Most of what follows rests on that novel, and on sentences that were made up.

**The rules** put て and で back, as those for ～とく and ～ちゃう do, for each kind of verb and the 13 endings in `te-oru.ts`; 思うとる and 言うとる come straight to 思う and 言う. They are a guess, so a word that is spelled
so comes first: 受けとる, 抜きとる, 見とれる and 年とった. Without that, 見とれていた was 見る.

見とる, 寝とる, しとる and 乗っとる are entries too, 看取る, 寝取る, 湿る and 乗っ取る. They are taken for this form, but behind を 乗っとる is 乗っ取る and 寝とる 寝取る: 会社を乗っとる, 妻を寝とる.

**とって is mostly 取って or the front of とっても**, and that is where this could do harm. The texts do not show it, as people who write これとってもおいしい are not in them. So:

- A verb in kana alone needs three letters before と, たおれとる, or is one of 22, たべとる. Else これ, それ, おれ, つめ, うえ and だけ would be 凝る, 逸れる, 折れる, 詰める, 植える and 抱く. Before し it needs three too or is one of 29, さがしとる, and ぼうし|とって,
  すこし|とって and むし|とる stay. Before い it is always one of a list, はたらいとる and うろついとる, as やさい, だいたい, さいてい and every adjective end so.
- A verb of up to three letters in kana does not begin in the middle of a word: 花が|さいとる, 遊びに|きとる and もう|きとる, but けしき|とった, そのとき|とった, はがき|とった, やさい|とって and しあい|とった. Behind kana there must be a particle or a word like もう,
  まだ or さん. That was found by putting とった, とって and とる behind 6,002 words of the dictionary in kana. With lists alone 1,328 had a changed tap with とった, and now 300 do, more than half of them only しとった, 湿る before and 為る
  now. Most others are nouns from the verb itself, いじめ.
- Behind a kanji the dictionary is asked whether the verb ends a noun: 値上げ|とった, 唐揚げ|とって, 一切れ|とった and 部屋着|とって, but 毎日食べとる. So for taps and for marks. Any noun counts: with common ones alone 唐揚げとって was 揚げる. The price is verbs right behind
  their noun, as in 今朝起きとる, 子供連れとる, 名前付けとる and 鍵掛けとる, since 朝起き, 子供連れ, 前付け and 鍵掛け are nouns; とる there is 取る, as before. きとる does not stand right behind a kanji, 葉書き|とった.
- とって before も is とっても, 笑う|とっても, お出かけ|とっても and 親切だし|とっても, but for 待っとっても, 死んどっても, 見とっても, 聞いとっても and 仕事をしとっても.
- とって in kana alone is 取って, but for さがしとって and what has っ, ん, い or う before it, わかっとって. もっとって is もっと|って but behind を, and こんどって is 今度 and って but behind 紛れ, 入り and 飛び.
- 従来|とった, 本来|とる, 思い出|とって, 所得|とった, 上着|とって, わたし|とった and 意見|とって, but 日本来とる, 手紙来とる, 熱出とる, 服着とる and 本をわたしとる.

Also not: に|とって; 見て|とる; 年|とる; 荷物も|うけとる; に|なっとる, as 担う, and が|なっとる, 我鳴る; も|やっとる, 催合う; も|しとる, 燃やす; 行こうと|しとる; 父は|としとる, 鳩; 言わ|ないと|って; いい|とって; そっと|ろうか; and やっと|れんらく. And とったん is とった and ん, no 突端, which it was at 70 taps,
also in 食事をとったんだ.

Measured at every place where the table gives a form of a word of the dictionary:

|                                                                          | Tatoeba, 249,030 sentences |       100 books | 106 texts in dialect |
| ------------------------------------------------------------------------ | -------------------------: | --------------: | -------------------: |
| taps changed                                                             |                  54 of 347 |       60 of 299 |       3,461 of 7,232 |
| places with a changed tap                                                |                   11 of 43 |        13 of 37 |           703 of 807 |
| readings on the page changed                                             |                          3 |               7 |                  223 |
| forms marked whole for their saved word, before and now                  |            30 and 39 of 42 | 24 and 36 of 36 |   104 and 693 of 781 |
| forms with a mark of a saved 取る, 湿る, 糸 and the like, before and now |                  19 and 15 |         8 and 5 |           271 and 72 |
| drags over the form, changed                                             |                         11 |              12 |                  677 |

Each place was also asked with ～てる in place of ～とる, which the reader has known for long: the same word came at 106 of 887 places before and at 691 now. The others were read. They are words with 取る, where ～てる makes
no sense, or this form is the better of the two, 来とる 来る for 来てる 来てる. All changed taps of Tatoeba and the books were read, and of the others every form with its word.

**Lost, by name:**

- In the texts two places, a tap in the front of 勘ちがいしとる, now 違い, and on the 次 of 二の次にしとった, now 次に, both as with ～てる. A saved 夫婦喧嘩 has no mark in 夫婦喧嘩しとる, nor a saved 馬鹿 in 馬鹿にしとる, as in 夫婦喧嘩している and 馬鹿にしている.
- 看取る is 見る in 母の最期を見とった, and 乗っ取る and 寝取る are 乗る and 寝る where を stands further off, 会社をまんまと乗っとった.
- はなしとって with 取る, 話, is 話す. 後片付けとった and 時間切れとった are 片付ける and 間切る, as only a verb with one kanji is asked about, and 雨着とって is 着る. A saved
  後片付け, 雨着, 支出, 到着 or 新居 has no mark there, though the tap on 支出, 到着 and 新居 is right. 汚れとって, 疲れとって,
  引き出しとって, 揚げとって, いじめとった, はじめとった and the other nouns that are also the stem of a verb can be either, and are the verb. A saved 引き出し has no mark there. やっとって感じ is 遣る, as in 仕事やっとって. お話しとっても楽しい has お話し.
- 扱いとった, 戦いとった and 行いとった are 扱く, 戦く and 行く, and 押し入れとって 押し入る. Behind nouns in し the noun and とって are one word, 梅干しとって, and its reading is too long by a letter: うめぼし over 梅干. So for 日差し, 物差し and 物干し. In kana the same
  for しゅうかんしとった.
- しんどって言うな has 死ぬ, as しんど and って are two words.
- 岬のとったんに, 突端 in kana, is 取る and ん. 思うとるすばん and 思うとらんぼう are cut behind る and らん.

In Bocchan no tap changes and no chunk of `yarn sweep:render`, and `yarn check:tap-consistency` stays at 99.4% in automatic mode, with 32 disagreeing pairs. A tap takes as long as before, 3.1 ms. The parts of the 570 words
of the dictionary with these letters stay.

**Left out:** other endings, 知っとられる, 知っとらず, 知っとりましょう and やっとれん. ～とん, 何しとん and 何しとんねん. ～とらへん and ～よる. Before も, 食べとっても, 生きとっても, 化かされとっても and 思うとっても, which stay とっても. In kana alone ～とって of verbs without っ or ん, あけとって,
たべとって and おぼえとって, and verbs that are not on the three lists, あれとる, しめとる, ほめとる, ぬれとる, でとる, ねとる, みとる and ほしとる. Short verbs in kana with no particle in front or at the start, はいとる, ついとる and とびらがあいとる, and 客きとる; きっとる, そっとる
and いそいどる. なめとる is 舐め取る, also where 舐めている is meant. ないとる is ないと first. だしとる at the start and behind で is 出し and しとる, 昆布でだしとって. 仲ようしとる is ようし 容姿 and 為る.
A tap on とる in って言うとる has no answer. A saved 湿る still has its mark in 仕事をしとった, as before. Behind ぼうし, むし, ほし and おかし a tap on
とる is 為る, where it was 湿る, and not 取る. In 熱出とる, 服着とる and 手紙来とる, with no particle and the verb in this one form, a tap on と is still 取る; on 出, 着 and 来 it is the verb, and 熱出とった is whole.

### 知らん is 知らない

2027-01-01, JTN-297. Speech says ～ん for ～ない: 知らん, 読まん, 見えん, 行かんかった. Only what is an entry by itself was found, 行かん, 分からん, すまん, つまらん and ならん. A tap on 知らん gave 知 ち and
欄 らん, 言わん 言 and 湾, 許さん 許 and さん, and いかん was 遺憾, "regrettable". Behind 食べ and 待て the verb was right, and ん was left over.

**With a kanji it is a rule** in the table of `deinflect`, for each row of verbs and for ichidan, with ～んかった. Older prose has the same form for a will, 和議を結ばん and 敵を払わんと, and speech for ～る, 忘れんな.
The verb is the same, so they need no rule of their own.

**In kana it is a list of nine verbs**, せん, できん, くれん, いらん, やらん, しらん, おらん, かまわん and もらわん, and only where the letters around them show it: そんなのいらん, and not おいらん; 教えてくれん, and not
かくれんぼ; 何もせん, and not せんせい. A rule for all verbs in kana would meet ん at 36,000 places, せん, ません, たくさん, みんな and へん, and hardly 200 of them are this form.

**いかん** is 行かん, "must not", behind は, が, て, と, ば and きゃ and at the start (`meant-in-kana.ts`), and not in いかんながら, 結果のいかんに or 結果いかんで. はいかん 配管, はせん 波線 and せんと 遷都 are two words.

What it must not take, and how (`negative-n.ts`): 手を|つかんだ, a phrase before だ and で; 佐渡|さん and 嫁さん, さん but behind some 20 kanji or kana, 許さん and 逃がさん; 言い|なさんな; 強い|んです; 来て|んだ; 寝んね;
暴れん坊; 負けん気; 知らんふり; 空かん; 押入れ|ん|中; 心|配せん, or a saved 心配 loses its mark; 十せん and このせん; and んと欲する, or 欲 is ほり. 来 is こ before れん and られん, and き before てん.

Measured at every place that the rules and the lists can reach:

|                                                   | Tatoeba, 249,030 sentences | books, 5.4 million letters |
| ------------------------------------------------- | -------------------------: | -------------------------: |
| taps changed                                      |                 289 of 873 |             2,214 of 2,696 |
| readings on the page changed                      |                         40 |                        336 |
| forms marked for their saved word, before and now |                  17 and 73 |                187 and 485 |
| drags over the form, changed                      |                 116 of 291 |                 822 of 965 |

All taps of Tatoeba were read and none is worse. The books were read word by word, and every mark that goes in both. Five go, 腑に落ちん and 姿を見せん, which are marked as the phrase now, as 姿を見せない is.
In Bocchan 39 taps change, all for the better, and 6 of 100 chunks of `yarn sweep:render`. A tap takes 7.1 ms for 7.0 in the books and 5.3 for 5.3 in Tatoeba, with as many queries, and a page as long as before.
`yarn check:tap-consistency` stays at 98.9% in automatic mode, with 369 disagreeing pairs for 372.

**Left out:** ～とる and ～とらん for ～ている, until the section above. やってられん. Other verbs in kana, 酒はのまん, as そのまんま and 室のまん中 are more frequent. Most single kanji + せん behind another kanji, 全然話せん, as 電話|せん is. ～ざる and ～なくちゃ.

### 思ふ is 思う, and 近き is 近い

2026-12-31, JTN-293. Books in the spelling from before 1946 write 思ふ, 迎へる and 言はない, and older prose of any time 近き星, 望み高し and 燃ゆる火. A tap on them
answered a name or the kanji alone, 思 あい, 近 こん, and 火 for the ひ of 思ひ, and the page had 給 きゅう over 給ふ. Of 85 such forms 2 were found.

**It is in the table of rules, not beside it.** `deinflect` has one starting form more, the same letters in the kana of today, 思う for 思ふ, and from there all rules for 思う hold: 思はれた, 思ひ出せない. Seven
rules add the literary endings: き and し of an adjective, and ゆる, うる and るる, 見ゆる, 与うる, 流るる. So a tap, a drag, the furigana and the marks of saved words all have them. A saved 思う is
marked at 思ふ, as it is at 思った.

**へ, は and ひ are mostly particles or begin the next word**, and that is where this could do harm. `old-okurigana.ts` asks for a sign of the verb twice: in the word, by the kanji and what follows
(`OLD_KANA`), and in the sentence (`isNoOlderForm`), which every one of the four asks:

- へ alone only behind a kanji that is no noun by itself, 迎へ and 考へ, else before the rest of a verb, 例へば but この例へ. Not 会, 歌, 問 and 超 at all: 会へ行く, 超へこむ.
- は before the rest of a verb, 言はれる and 言はない, not behind a kanji that is a noun, 損はない, and behind another noun only where nothing else can be meant: 昨日言はれた, but 筋合はない.
- What begins another word is one: 会は|ずっと, 声は|りっぱ, お通|ひとり, 敵|ふたり, 赤|きつね, 今|きめる, 大変|うるさい.
- し is an ending only where no other follows, not in 新しい, 楽しみ or 勉強して. So 難しすぎる is 難しい and すぎる now, where it was 難し かたし and しすぎる.

Measured at every place that the new forms can reach, in all 249,030 sentences of Tatoeba and in 5.4 million letters of books, most of them of today:

|                                                   |         Tatoeba |           books |
| ------------------------------------------------- | --------------: | --------------: |
| taps at these places                              |          20,526 |          12,584 |
| of them changed                                   |             387 |           2,818 |
| readings on the page changed                      |             113 |           1,006 |
| forms marked for their saved word, before and now | 7,148 and 7,340 | 2,822 and 3,897 |
| drags over the form, changed                      |     77 of 5,060 |    681 of 3,116 |

In Tatoeba no へ or は that is a particle became a verb. All its changes were read, and one sentence is worse, ひと言ふた言. The changes in the books were read word by word, and
some 150 in their place. On the page 給 is たま for きゅう 149 times, and 思 おも where it had nothing. Page and tap agree but for 13 places, see "Accepted". Of the 5,414 taps of the next section 82 more lose a
name that was not meant, and no right one goes.

`deinflect` asks only the rules that end in the last letter of the word now, with the same answers for 2.5 million spans. With the new rules in the old way it took 40 % longer than before, 1.1 ms a tap and
77 ms for the marks of a page. Now it takes a seventh of the time. Measured in turns with master on a busy machine, at the median:

|                            |  before |     now |
| -------------------------- | ------: | ------: |
| a tap in the books         | 19.6 ms | 19.1 ms |
| a tap in Tatoeba           | 13.3 ms | 13.0 ms |
| furigana for 3,000 letters |  871 ms |  786 ms |
| marks for 3,000 letters    |  669 ms |  550 ms |

`yarn sweep:render` has 1 of 100 chunks of Bocchan changed, ひさ over 久し振. `yarn check:tap-consistency` stays at 98.5% in automatic mode.

**Accepted:** the first answer to a tap on the kanji of a verb that is not common stays the kanji, 厭 in 厭ふ, while the page has いと over it. A tap weighs a common
noun of one kanji, 厭 いや, against a verb that a rule had to find and that is not common, 厭う, and takes the noun; written 厭う, it is the word as it stands and wins. The page
takes the longer word. That is so in 11 of the 1,006 places, with 厭ふ, 労ふ, 報ふ, 係ふ and 生ふ, and a tap on the ふ gives the verb. Two more differ, 悲しゅう and 顔が見ゆる. 向ふ is むこう, as 向う is. 行はない is the verb, though 行 can be a line.

**Left out:** ～ん, until the section above. つ for っ, 思つた and 言つて. 思へど. 味はふ, as 味はふつう is of today. し behind a noun, 風寒し, as 勉強し is one word.

**Rejected:**

- **A second tap on the text in today's kana**, as for old kanji. It would find the same, but not for the page and the marks, and would ask every sentence with 私は twice.
- **Matching by the column of the kana**, 救 and any of ふひへは for 救う. The table does the same with the endings it has.
- **An old spelling that takes its kanji from the word before**, as 食べた does (`isVerbForm`): 武蔵 before ひとり was cut by 蔵ひ, and 勉強 before して by 強し.
- **The kana alone, without the sentence.** In the books it took 筋合はない for 合う, 柳生へ for 生える and 武蔵はうなずいた for 蔵う.
- **し for 正し, 著し, 激し, 愛し and 若し:** they are 正す, 著す, 激す, 愛す and もし.
- **A form without its place**, in the split that finds the marks: 敵ふ of 敵う took ふ from 敵ふたり, and ふたり lost its mark. So did 新しい in 記憶に新しい, as the parts of a phrase were
  asked for without what follows, 新し|い. The sum of all marks had grown and hid it; only the places that lost one showed it. Now no sentence of Tatoeba loses one.

### A place is proved by its second entry, 新宿 by 新宿駅

2026-12-31, JTN-313. A tap split 新宿, 池袋, 帯広 and 釧路 into single kanji, and with names on the page read あらじゅく and いけふくろ. The counts of `name_freq` are of people, so nobody was seen with these, and of
several readings the page took the first.

**The data proves a place itself**: it lists 新宿駅, 帯広市, 練馬区 and 愛知県 as well, and those nearly always have one reading (`readingsOfPlaces`). 8,211 names have such an entry, a city or ward before a station. It is
asked only for a name of two kanji or more that is listed as a place and that nobody was seen with. The furigana, a tap and a drag ask the same function.

| places of the data, alone in Xに行った。      |     n | read right, names on |   now |
| --------------------------------------------- | ----: | -------------------: | ----: |
| all of them                                   | 8,211 |                6,534 | 7,037 |
| of it cities, wards and prefectures, no count |   449 |                  322 |   381 |
| of it only stations, no count                 | 5,693 |                4,670 | 5,114 |

505 are won and two lost, 岳南江尾 and 備中箕島, compounds whose end is another place. With names off no page of the 8,211 changes: what it shows of places then are words of the dictionary, 東京 and 渋谷.

**Brakes**, from every place without a count in the texts, 110 in Tatoeba and 907 in the books:

- **No noun in front of it in kanji**, or 薬院 is a place in 施薬院 and 坂城 in 赤坂城. 昨日新宿に and 来月蔵王に are right, as `frontOnPage` knows an adverb.
- **A station gives way to a given name**, 波子 なみこ and はし, **and to 今**, 今船に乗って. A city does not, 熱海 and 今治.
- **区 proves nothing for a name in 町**: 寿町区 and 本町区 are no wards, and 寿町 in Yokohama is read otherwise. Where a station is read otherwise too, 本町駅 ほんまち, the name stays as it was. In all ten places of
  the books it is ほんちょう, a street of Edo.
- **向島 むこうじま by hand** (`READ_BY_HAND`): 向島駅 is むかいじま in Kyoto, and the stations of the quarter in Tokyo have other names.

| a tap that changes | places | right | another thing read the same | wrong |
| ------------------ | -----: | ----: | --------------------------: | ----: |
| Tatoeba            |     31 |    30 |                           0 |     1 |
| books              |    439 |   398 |                          15 |    26 |
| Chinese works      |     24 |     2 |                          12 |    10 |

The wrong ones are a word or an older place in the same kanji, one to three times each: 大府, 時庭, 榎井, 生麦 as raw wheat and 上郡. Before the brakes 71 of 520 were wrong in the books.
A reader who did not know which answer was which judged 178 of the changes, taps, drags and pages: 153 were better after the change, 24 before and one neither. Eleven of the 24 are in the Chinese works, 関内
inside the barrier.

**A drag over exactly a name is that name**, if no word is so long: 新宿, but also 田中, 高橋 and 諸葛亮, which had been 田 and 中. It asks what a tap asks (`nameMayOverrideShorterWord`), and the words stay below it. Of 5,000 drags over
random kanji of the texts 212 change, nearly all of them names of people, and a few are compounds that the data has as names, 中央市場 and 今市場. 自由が丘 too, as its station proves it. Not where a word goes on in kana behind it, 明日来 in 明日来る.

**Accepted:** 栄町 えいまち and 東町 あずまちょう on the page stay as they were. 下浦 is しもうら, and したうら in Miura. 大洗いをする has 大洗 on its 大. A drag over a counted name has the commoner person first, 福生 ふくお.

**Still so:** a drag over 江の島 and 緑が丘, which nothing proves, is split, as 家の前 has to be. 熱海発 is 熱海 on 熱 and うみ on 海. 大分 だいぶ, 三重 さんじゅう and 宮城 きゅうじょう are words, and the word comes first. 東京新宿 and 江戸南町 are split, as a noun stands in front.

### A place that is a rare word or a few people too, 上野 and 西宮

2027-01-01, JTN-294. The rule above leaves out a name that anyone was seen with, and a word of the dictionary wins over every name. So 上野 had こうずけ on the page and on a tap, the old province, 上田 じょうでん, 河内 ハノイ and
岩国 いわこく, with names and without, and 西宮 had にしみや with names on. 渋谷, 品川, 千葉, 福島, 長野, 秋田 and 目黒 were right. Of the 865 names that a city, a ward or a prefecture proves, 112 were read otherwise
with names on. What the texts say was looked up for each of the 112.

- **23 places go before the word in their kanji** (`PLACE_OVER_WORD`), on the page, a tap and a drag, with names and without. They are those that the texts hardly ever have as the word, and stations like 三宮, 鶯谷 and
  水道橋. Some only before certain words (`ONLY_BEFORE`): 上野国 is still こうずけ, 宮城前 きゅうじょう and 春日の候 しゅんじつ, and 大分 and 三重 are the place in 大分に行く, 大分で生まれた and 三重に住む, and not in
  大分からかわれた, 三重ではない and 三重に行われた. The texts have one such place for 大分 and none for 三重, so these two rest on written sentences.
- **A city proves its name where at most 16 people were seen with it** (`SELDOM_A_PERSON`), 尼崎, 米子, 福生 and 吹田. A station does not, and neither does 区, as 上地区 is 上 and 地区. 亀岡, 小浜 and 国分, which more people have,
  and five wards are read by hand.
- **Before a title it is the person**, if people are clearly called so: 西宮さん にしみや, 国分さん こくぶん, and 亀岡さん かめおか, 21 to 16.

| places alone in Xに行った。 | n     | right, names on | now   | right, names off | now   |
| --------------------------- | ----- | --------------- | ----- | ---------------- | ----- |
| cities, wards, prefectures  | 865   | 753             | 815   | 322              | 341   |
| only stations               | 5,578 | 5,000           | 5,008 | 1,687            | 1,715 |

None was lost. In the texts 299 places change, mostly 河内, 上野, 安土, 上田, 烏丸 and 厚木, and nearly all are better. Worse are 春日 in a month of spring, 大洲観音 おおす, which was たいしゅう, 鞍馬 the gymnasts' horse, 宮城等を周覧,
and 向日 and 湖西 in Chinese verse. Of 12,000 other lines 13 change, all to the place.

170 sentences that a reader wrote who had not seen the code, 90 with a place, 30 with a person, 30 with a word and 20 with more kanji beside the place: 57 were right on the page with names on and 157 are now, and 43 and 141 on a tap. Of
the 90 places 86 are right, and none was. Without names it is 39 and 97: a name that is no word is not shown there.

**Accepted:** 武生 as a given name and 米子 as a woman are the cities, and so is a surname without a title, 担当の松阪. 茅野さん is ちの, as 12 and 13 people say. 都城 as a capital of China is みやこのじょう, 宮城の一部 in a book of the war みやぎ,
ローマの水道橋 すいどうばし, and a field is no more じょうでん or げでん. 三重にある and 三重では without a comma stay
さんじゅう, and 大分の, 大分は, 大分が and 大分と だいぶ. 三重から通した糸 and 大分ではしゃいだ are the places.

**Left as they are**, as the texts mean the word or the person: 高山, 平野, 川口, 青梅, 国立, 取手, 中原, 南国, 北上, 日向, 上京, 御所, 中間, 出水 and 三次; 古河, as 古河財閥 and most people are ふるかわ; 熊谷, 三田, 竹田, 麻生, 角田, 長田, 柏原, 八代 and 新城; 豊島, which is mostly a person,
とよしま, and 秦野, as 秦野屋 はたのや is a merchant in 89 of 92.

**Rejected: every uncommon word gives way to a name that many people have.** 洋行, 山上 and 和人 are the words in the texts. 正子 is a person there, and some 30 such names are read by hand since, see "Names read by hand".

### 戦い|で is no そよいで, and 雪|がない no すすがない

2027-01-01, JTN-294. A noun that everybody knows had the reading of a verb that hardly anybody writes, where a particle makes it look like a form of it: 戦ぐ そよぐ, 雪ぐ すすぐ, 愛でる めでる, 侍る はべる, 扱ぐ こぐ, 料る りょうる, 恋う, 空く すく.

**Found by trying all of them**: the 930 common nouns that share their kanji with a verb or an adjective, each before 55 particles and endings. 2,625 of these 51,150 pairs had another reading than the noun alone. Most are right,
急|がない and 帰|って, and what was left was looked up in Tatoeba and the books.

- **The noun, whatever stands in front but for the next lines** (`NOUN_AND_PARTICLE`): 戦い and 扱い before で and だ, 愛 and 賞 before で, 雪 and 熱 before がない, 侍, 将 and 象 before たち, 礼 and 点 before しか, and 料理, 恋, 空, 背, 象, 息, 敵, 熱, 円 and 侍 before って.
- **曲, 点 and 骨折 before って only behind この, あんな, 好きな, モーツァルトの, 気に入る, いい and 聞いた**, この曲って. In 28 places of the books 曲って is まがって.
- **The verb stays** right behind を, 花を愛で、, 龍を象って作る and 恥を雪がなければ, but not in 自由を戦いで勝ち取る and 城を侍たちが囲む, in 愛でる, 愛でながら and 愛でぬ, in 草が戦いでいる and 風に戦いで, in 枕もとに侍って, and where って goes on as a verb does, 顔が熱って来た and 曲っている.

Of 192 lines of the texts with one of these 88 places change on the page. 87 are the noun, and one is not, ゆらめき戦いで、. A tap had the noun in most of them before, and has it in all now. Of 150 sentences that a reader wrote who
had not seen the code 130 were right before and 145 are, none lost. 変って, 光って, 点って and 冠って stay verbs, as old books write them so.

**Accepted**, all of them rare verbs that are the noun now: 葉が戦いだ and 頬が熱って痛い without more; one with a word between it and its を, 花をこよなく愛で、, 龍を大きく象って and 汚名をきっと雪がなければ, or with に, うるはしさに愛で、;
and 曲って behind a の that stands for が, 腰の曲って小さい老人, or right behind た, いい and な, 左に折れた曲って, 道がいい曲って and 急な骨折って疲れた, and 誰にも敵っていない. No text here has 聞いた曲って or いい曲って; these rest on written sentences. A second set of books has three such places among 18 that change, うるはしさに愛で、, 熱って痛いあたま and お互いに愛で戴いている.

**Still so:** 好きだった曲って and この曲って来る？ are まがって, and 愛でよかった and 世界を愛で満たす are めで. 例がない is ためしがない, as the dictionary has that as one word, 氷って, 番って and 足って are verbs also where somebody asks what the
noun is, and so are 雪がなきゃ and 熱がなきゃ.

### A person without a count is proved by the text, 関羽 and 曹操

2026-12-31, JTN-251. A tap on 関羽 had 関 and 羽, as `name_freq` counts people of today and nobody was seen with the name. Nothing in the data alone tells such a name from two words side by side: of 1,621 places
in Chinese works where a name without a count would have answered, 370 were wrong, and of 510 in other books 229.

**Seven things together say it** (`personInText`), for a name of two kanji that nobody was seen with:

- the data has it as a given name, a person or unclassed, and not only as a surname,
- **that entry is read on in both kanji**, かんう, with a shortened first and a voiced second, りょうぞう,
- **it is no place**: 旭川, 高雄 and 清洲 are given names too, きょくせん, and a text speaks of the place,
- **no woman has the name**, 静葉 しずは beside せいよう, unless the person is no mere given name, 晏子 あんし beside あこ,
- **no word of the dictionary begins with it and is read otherwise**: 大英 is not たいえい, as 大英帝国 is だいえいていこく, and 正精 not せいせい, as 正精進 is しょうしょうじん,
- **no kanji stands directly in front of it or behind it**, on a tap,
- **the text has it three times within 1,500 characters to either side.** The reader makes that text as it makes the page, so notes, 《》 and ！ are in it as the page has them, and only such a name asks for it: 13 of 600 taps,
  a few milliseconds each. Without a text, and in word mode, all is as before.

It was found on one set of books and counted on 26 others, 2.4 million characters with their notes, by the ruby of the same book:

| places of names without a count | tapped | now the person | with ruby | read the same | otherwise |
| ------------------------------- | -----: | -------------: | --------: | ------------: | --------: |
| Chinese works, ten              |  2,500 |          1,318 |     1,210 |         1,209 |         1 |
| other books, sixteen            |  3,500 |            343 |        49 |            36 |        13 |

In the Chinese works a tap had one in five of these right before. Of the 13 four are wrong, six are another sound of the same name, 文台 ぶんたい and 鵬斎 ぼうさい, and three are 平洲 へいしゅう, where the ruby is on another ひらしま. The 402
without ruby were read: they are people but for one 郷人, the people of a village. The rest of the gain is in 伊沢蘭軒: 蘭軒, 柏軒, 抽斎. On 2,400 random kanji of the same books nothing changes but 47 taps on such people. In
Bocchan and Tatoeba nothing changes.

A reader who did not know which answer was which judged 113 changes, each name once for taps and once for drags: 102 were better after the change. Nine letters did not fit the reason written beside them, and by the
reasons it is 107. The six that were better before are 正精 and 香亭, twice each, 之通 in 迄之通 and 屏山 in 南屏山. 正精 has become two kanji again since, by the
words of the dictionary.

**A drag over exactly the name is the person too**, also in 曹操軍: 1,443 and 502 of the same places, where it had been 曹 and 操. The kanji are still below it. So is a drag over a piece of a longer name, 徳右 in 徳右衛門, and over 屏山 in 南屏山.

**Accepted:** a person of Japan whose name is read kun and has an on reading in the data, 弘賢 ひろかた and 正遠 まさとお, is answered こうけん and しょうおん, and 香亭 こうてい is きょうてい there. 迷羊, the stray sheep of
Sanshirō, is a person. A person who has the name of a place, 北平, stays two kanji. 蘇門 does too, for the words.

**Still so:** a name that the text has once or twice, 蘇秦 in a list, and on a tap one that touches another kanji, 曹操軍. A numeral behind it is none, 関羽一人.

**Rejected:** every such name where **no word begins at either of its kanji**, and every one that **stands there again nearby**. Of the places judged on the first set of books 319 of 1,213 and 291 of 1,469 were wrong in
the Chinese works, 176 of 405 and 126 of 329 in the others, and both together 248 of 1,090 and 100 of 267. The data often has a Japanese name in the same kanji, かえ for 花栄 かえい.

### A name in front of a number keeps its last kanji, 田中|一人

2027-01-01, JTN-251. A tap on 中 of 田中一人 had 中一, on 藤 of 佐藤一斎 とういち, and on 生 of 柳生一刀流 only 生. Of names as long the walk takes the one that begins at the tap, and 生一 is a name of the data, though one
that then loses to the single kanji. The page reads these places right.

**The name in front comes first** (`nameBeforeNumeral`) where the answer begins inside it and has its numeral behind it, and where **more people were seen with it** than with the answer, or the text proves it a person. It is
the name from where the kanji begin to the numeral, and nothing then begins inside it.

- 中一の弟 has no name in front, and 鵜川庄三 and 平田森三 keep their given names: 川庄 and 田森 do not begin where the kanji do.
- The answer has to end in the numeral: 羽二重 stays in 黒羽二重, and the place 北九州 in 新北九州. Only a whole person of the data may have it in the middle, 岡八郎, who hid 片岡 and 八郎 in 片岡八郎. 安五郎 in 森安五郎 is a given name, and stays.
- No name that begins or ends in a numeral is in front: 一城一兵 is two counts, and 五十 in 金五十銭 one number. 数 is no numeral here, or 旗本数名 and 正実数 lose 本数 and 実数.
- **A name that the walk itself refuses does not count**, 駒尺 in 駒尺八: a tap on 尺 was left without any answer, as 12 of 1,500 made-up places were.
- **鈴木一 and 井上一 are whole persons of the data**, nobody else was seen with them, and they hid 鈴木 and 井上 on a tap. The given name 小平二 hides 小平 no more where a count begins, 小平二冊, by the rule of the page in the next section. 保己一 and 久仁一 stay, and the surname 金田一 always.
- **A numeral behind a person that the text proves does not touch it**: 関羽一人 and 柏軒七歳. But 鉄三郎 is the name in 子鉄三郎.

Every name without a word of its own that stands alone in front of a numeral, and every surname in front of a given name that begins with one, 1,484 places in the books and Tatoeba, was tapped on each kanji. All of them had
the name in 719, and have it in 935. All 216 changes were read, and 210 are better. Of 1,500 places where any kanji stand in front of a numeral 15 change, all of them such names, and of 2,400 random taps none. A tap in front of
a numeral asks two queries more, of 165, and takes no longer. A reader who did not know which answer was which judged the 111 different ones of an earlier state: 104 were better after the change, three before, and four neither.

**The reading that a count has on the page is the first on the card**: さんぞく for 三足, はっぽん for 八本 and じゅっかい for 十回, by the question the page asks (`isSaidAsCounted`). Of 1,254 counts in two kanji these three change.

**Accepted:** 中平六年 and 隆安五年 are eras of China, and have the persons なかひら and たかやす; 河北 is かわきた, 園中 そのなか, and in Chinese lines 孤村 and 山沢 are people. They were single kanji, and 中一. 竹内数馬 has 内数, as before. 子鉄三 without 郎 has 子鉄 if the text has that three times.
Where one kanji may be the surname, 森長七 and 西平八, the name that more people were seen with wins.

**Rejected:** the **page's reading first for every count** that has it in its entry: 一箱 いっぱこ, 三尊 さんそん and 五色 ごしょく.

### On the page a name gives way to the numeral of what follows, 井上|一郎

2027-01-01, JTN-251. With names on, the page read 井上一郎 as いのうえはじめ and ろう, 女国二十二 as くにじ and じゅうに, and 明三日 as めいぞう and ひ: 井上一 is a person of the data, and 国二 and 明三 are given names. The page
takes the longest name, and the numeral belongs to what stands behind.

**A name that ends in one numeral gives way where that numeral begins something with what follows** (`endsInOthersNumeral`, asked by the page and by a tap):

- **a number that goes on**, 国|二十二, 兵|二万, 兵|二三百 and 朝倉|一五〇. 三二十 is none, and nobody is 三四十歳: 憲三|二十五歳 and 憲三|四十歳 keep the name;
- **a month**, 春|二月, 秋|八月, 閏|二月 and 又|三月, where the page with names and counters on had 春二 and 月 つき. 憲三|月見 and 憲三|月光 keep the name. Or
- **a word, a count or a name of the data** of two or three characters, 井上|一郎, 鈴木|一行, 明|三日 and 鈴木|一大事. Two numerals are a word only as neighbours, 文稿|二三巻: the data has 三一 さんぴん, which cut 憲三|一行.

It keeps its numeral

- before a title, 鈴木一氏, and where a common word crosses the end of the other: 鈴木一|博士, though 一博 is a given name, 順二|夫人, 憲三|大佐 and 俊三|社長. Before a number only the words of a short list are asked (`WORD_LIKE_NUMBER`), as 百人 and 十人 would hold back 三百人: 十月, 十字架, 百姓, 百科, 千葉, 千島, 万国, 万一 and the like. 又は, 共に, 両人 and 両名 are taken as never counted. A longer entry is asked as well, so that 大事 does not hold back 一大事, and a number before 丁目 is always one;
- where it is a surname itself, 金田一|春子. Names in two kanji are so many that this is no evidence there: 兵三 and 金五 are surnames of the data as well;
- where what remains is read otherwise alone and is no surname: 保己一, as 保己 is やすみ, and 喜久三. Of two kanji the first has to be read by its sound alone: 伝七|郎, as 伝 is つて, and 角三;
- where nothing begins at it, 鈴木一は and 井上一も, and where it ends a number, 百八. Nothing begins with hiragana, though katakana counts, 三カ国: 三とい in 憲三という人 and 三して are forms of 三つ and 三する to the dictionary.

Every line of the books and Tatoeba in which a name of the data ends in a numeral with a kanji behind it was rendered before and after, 7,514 in all. 275 change, in 327 places, and every kind of change was read. The ages in a chronicle are the most, 国|二十二 and 春|四十一 where くにじ and はるよ
stood, then 丁|二郎, 兵|三万, 井上|一郎, 挙|一男|二女 and 朝倉|一五〇. Where the books print a reading at such a place the page has it in eight more, and in one no more. Of 1,779 made-up pairs of a name and what begins with a numeral 865 change, and of those a sample was read and was right. Of 10,157 taps in 2,517 lines
with such a name 36 change, and 祐八 is the one that is worse. Names off and every other line stay as they were. A page and a tap ask as many queries as before, 40 and 146, and take as long, 235 ms and 17 ms (medians on a busy machine).

**The tap has one rule less.** Of its own it had a rule for 小平二冊, which is this one. It still has 鈴木 first in 鈴木一は, where the page shows すずきはじめ: a card names the person second, and a page can show one reading.

**Regressions, accepted:**

- 権六勝敏 (2 places) and 権六勝家 (1) have 権 and 六勝 for 権六, as 六勝 is a name too;
- 無一坊 (2) has 無 and 一坊 for 無一;
- 祐八字子哲 (1) has 祐 and 八字 for 祐八, on the page and on a tap;
- 半七郎 (8) has 半 and 七郎 for 半七 and 郎, which sounds the same.

In none of the texts, and worse if they come: a word of three characters that takes the numeral, 武一時代 with 一時代, 武一家族 and 憲三番組, which the same rule needs for 剣|一振り and 鈴木|一大事. And one character behind a name that makes a word, a count or a name with its numeral. 憲三宅 has 憲 and 三宅, 善一師 and 井上一師 かずし, and a credit, 憲三作, 憲三訳 and 鈴木一編, has 三作, 三訳 みわけ and 一編. Nothing crosses there, and the same characters are what mends 明|三日. A name seen 20 times or more, 誠一 and 健二,
gives way to nothing. 伝七百両 has 七百, which can be meant, and two names side by side, 順二三郎, have 二三郎. Of 兵|三万一 the page makes 兵三 and 万一, of 国|三万里の長城 国三 and 万里の長城,
and of 国|二千切手 and 兵|二千切符 国二 and 兵二 with 千. With counters on 兵|一両人 and 兵|一両名 have 兵一, as 両人 and 両名 hold the name back.

**Still wrong:** 井上一二三 has 一二 and 三, and 金田一郎 きんだいち. The nickname 鎮三山 ちんさんざん was しげみ and やま, and is ちん and さんやま. 相一男児 and 唱一歌人 (1 each) are still そういち and しょういち, as 男児 and 歌人 cross the end like 夫人 in 順二夫人. What stands behind is right and not always its reading, 二里 にさと, which is no matter of this rule.

**Rejected:** **not asking names in two kanji whether a common word crosses the end**, which has 一男児 and 一歌人 right, and cuts 順二夫人, 憲三大佐, 俊三社長 and 武一来た, which newer books are full of and these texts are not. **Any two numerals as a number or a word**, which makes 道|三一|行 of 道三|一行. And **surnames that give way as well**, which makes 金田|一春|子.

### The page reads a person without a count as a tap does

2026-12-31, JTN-251. With names on, the page read 関羽 as せきわ and 智深 as さとみ: where nobody was seen with any reading, it took the entry with the strongest class, or the first. Nine of 91 persons of the section above
were read otherwise there than by a tap.

**The page takes the same person** (`personsReadOn`), by all that is said above but the text and the kanji beside the name, so 曹操軍 has そうそう. It builds itself in pieces of a few hundred characters, and a name would be read in two ways in one book. It does not need the
text, as it does not decide whether there is a name, only which. Every line with such a name was rendered before and after, and every 97th besides, 8,072 in all:

| readings that change, names on | right now | right before | neither | no ruby |
| ------------------------------ | --------: | -----------: | ------: | ------: |
| Chinese works                  |       867 |            2 |       2 |     250 |
| other books                    |        24 |           16 |      20 |     265 |
| Tatoeba                        |         0 |            0 |       0 |       2 |

In these lines not one reading comes or goes, only what it says. Before って and と a surname gives way where a person does not, 城太って. With names off none changes. 11 of the 16 are 平洲 へいしゅう, where the ruby is on another ひらしま. Much of what has no ruby is no person but two words side by side, and there the on
reading is the likelier, 百歩 ひゃっぽ for ひゃくぶ and 百鬼 ひゃっき for おきそ. A piece of some 730 characters asks 1.2 queries more, of 41, and takes no longer.

**The words of the dictionary** keep 大英 だいえい and 猶一 なおいち, 17 places of the other books. What stands behind the name was the other idea for 大英, 類典 or 人種, but one of its eight places has nothing behind it.

**Of two persons read on the first counts**, and the data has them by their kana. In 44 names they differ only in the voice behind the first kana, and there it is the given name, 啓士 けいじ and not けいし, 紘司 こうじ, 勇史 ゆうじ.

A reader who did not know which reading was which judged each of the 137 names once: 111 were better after the change, 11 before, and 15 were wrong in both or even, most of them two words side by side.

**Lost by name:** 信西 しんぜい, 重源 ちょうげん, 四明 しめい and 円爾 えんに, whom the data has with another on reading too, しんざい. 苔石 こけいし, 定明 さだあき and 安本亀八 かめはち. A tap says the same of them.
關羽 in old kanji stays two kanji on the page.

**Rejected:** the **given name before the unclassed** person everywhere. It mends 信西, 重源 and 四明 and loses 相国 しょうこく and 大仙 たいせん: in the Chinese works 97 places right instead of 149, by the ruby.

### Names read by hand, 陽斗 and 正子, and 日本|山岳会

2027-01-02, JTN-268. With names on, 陽斗 was ひと, 正子 しょうし, "midnight", and 日本山岳会 had the mountain 日本山 ひもとやま. All texts were rendered as the reader asks, names on and counters off: 65,849 different lines
of books and all of Tatoeba. A tap asks the same.

| kind                                                               | places in the books | in Tatoeba |
| ------------------------------------------------------------------ | ------------------: | ---------: |
| a usual reading that the counts do not know, 蓮太郎 was はすたろう |                 347 |          0 |
| a person in the kanji of a word, 正子 and 本田 ほんでん            |                 472 |         27 |
| the same before a title only, 大作君 たいさく                      |                 174 |          9 |
| a name that ends inside a word, 本太\|平記                         |                 136 |          8 |

These 1,129 places are in 66 works, and few names make up most of them: 蓮太郎 183, 竜之助 164, 修造 159, 大作君 142. Each was read, and four are worse.

**The usual reading** (`USUAL_READING`). It counts as seen often only to be first, so that 舞台 still cuts 愛舞 in 愛舞台. A reading that people were seen with always goes before one without a count, so what is left is the names that hardly anybody was seen with. Of 207 names of children that
published lists of 2024 and 2025 print with a reading, 101 were read so, and 120 are now. 56 have a reading that the data does not have, 結翔 ゆいと and 咲茉 えま. Listed are names seen three times at most, and
竜之助 of Daibosatsu Pass, たつのすけ.

**A person over a word** (`PERSON_OVER_WORD`). 23 words are persons at every place in the texts, or the word is read so too, 大石 and 山下, but for 牧野 below. Five of them are in no text and rest on the counts: 郁子 むべ, 清美 せいび, 俊彦 しゅんげん, 勇夫 ゆうふ and 竜馬 りゅうめ.
Five are the word at some places, 兵部大輔 and 陸軍大輔 たいふ, 本田に植える ほんでん, 神田で稲を刈る しんでん, 伸子で張る しんし and 晶子の大きさ しょうし (`NOT_BEHIND`, `NOT_BEFORE`). The texts are mostly older, and hide what a modern one means: 光子 the photon, 三輪トラック, 順子 in mahjong, 白石 in go, 山名の由来 and 寺の山内.
So these are persons only **before a title**, as is every word of two kanji or more that people are clearly called by otherwise. These are some 480.
Of some 160 common ones only 70 are so called, 高山 and 大作 (`CALLED_LIKE_COMMON_WORD`), as 君 is きみ in 一生君を守る and 正直君には, 照明さん lights the stage and 英雄様 is a hero. 一葉さん is mostly the writer, いちよう. 神木様 and 二神様 are holy, though 二神さん is somebody, and 小熊ちゃん is a bear cub. Of some 320 uncommon ones all but 16, 貴人さま and 平生君は (`NEVER_CALLED_SO`). One kanji is left out, 神さま and 金さん, and so are a profession, 新人選手, and
文明様式 and 西方君主, which only begin like a title. 兵部大輔殿 is たいふ with a title too. **It stays the word and changes only its reading**, so that 石油会社 still cuts 大石 and 下り 山下. A tap asks it for the word it has found, or 田 of 本田家 would say ほんでん, as 田家 is a name.

**A name that ends inside a word.** `isCutByWord` asks for a common word. Any word in kanji cuts a name now that fewer than 20 people were seen with, if it

- has three kanji or more, and what stands behind the name is no common word itself: 本|太平記 and 中|鹿児島, but not 嬉野|球場 by 野球場 or 谷田部|隊長 by 部隊長. Nor by 太郎 and 三郎,
- or stands behind 大, 小, 新, 本, 今, 又, 御, a numeral and the like: 大|遠忌, 二|町歩 and 今|金欠,
- or is a count behind a name that nobody was seen with: 米|一升, 縦|一列.

It does not where a title, 家, 兄弟, 工場, 着 or a kind of place follows, 七平家, 三義兄弟 and 大町着. Nor is a shorter cut taken: 小伝馬船 stays 小伝馬, as it would be 小伝. No mountain stands before 岳 and another kanji, so 山岳 cuts 日本山, though 日本 alone is read otherwise. Nor does a word cut a surname before a given name that people have, 今本|邦雄 by 本邦 and 大北|大輔 by 北大, though 大輔 is a word: of 63,700 made-up full names with such a surname and a given name of two or three kanji none is cut. One of a single kanji keeps it only before a title, 今中|正さん.

With names off no page changes: 480,532 parts of the texts up to 8 characters have the same entry, and 67,817 lines the same page, with counters on and off. With names on two of these parts are read otherwise, 蓮太郎 and 竜之助, as the persons are found on the page. `sweep:furigana`, `sweep:render` and
`check:tap-consistency` are the same. Of 7,500 taps at random 5 change, all on these names. An automatic tap does not ask the setting, as before, so it says だいさく for 大作君 with names off too. Where a whole name is listed a tap and a drag go by that, 一徳 いっとく in 岸部一徳: in real full names 499 of 3,590 taps and 1,665 of 3,590 drags are right now that were not, and none is wrong that was right. In word mode none changes. Every word of the rule was tapped on each kanji before six words, 6,024 taps: 75 say otherwise than the page, as on master, and the same ones.

**Accepted:**

| text                       | now                          | right                                                                                               |
| -------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------- |
| 牧野の一戦                 | まきの                       | ぼくや, a battle in old China                                                                       |
| 二口三口取交している       | 三 口取                      | 三口 取交し                                                                                         |
| 本町筋に出た               | 本 町筋                      | 本町 筋                                                                                             |
| 白水君                     | しろうず                     | neither is right, nor was しろみず                                                                  |
| 今里山, 新野球場           | 今 里山, 新 野球場           | made up: 133 of 918,000 seldom names before one of 180 words                                        |
| ロッキー山下の禿鷲         | やました                     | さんか                                                                                              |
| 正子 and 愛子 as words     | まさこ, あいこ               | しょうし, midnight, and いとしご. In no text                                                        |
| 和子さま, 修造, 竜馬       | かずこ, しゅうぞう, りょうま | わこ, a young lord, しゅぞう, repair, and りゅうめ in shogi. In no text                             |
| 土方さん, 千家様, 町村さん | ひじかた, せんげ, まちむら   | どかた, a labourer, せんけ, a school of tea, and ちょうそん. Mostly they are people                 |
| 三角ちゃんと書けた         | みすみ                       | さんかく, with the adverb ちゃんと. 真理ちゃんと遊ぶ is much more frequent                          |
| 今中正が, 八神武が         | 今 中正, 八 神武             | 今中 正, 八神 武: seldom surnames before one kanji without a title, at most one full name in 66,000 |
| 真理先生, a novel          | まり                         | しんり                                                                                              |

**For the dictionary, not done here:**

- **Nobody was seen with 47,617 spellings of several readings.** The readings of their kanji in the names that people were seen with can rank them, 斗 と and 菜 な. Of 6,342 given names taken out of the counts the first entry is right for 2,776 and the best by kanji for 4,707,
  if it has to be four times as likely. It would change 6,651 of 19,237 given names, 歳三 さいぞう to としぞう, so it belongs in the data. Not for places: of 42 that the ruby of the books can judge 22 were better and 20 worse.
- **290 entries have two spellings in one field.** See the next section.

### One row for each spelling and reading of a name

JMnedict has entries with several spellings and readings, and the extended data kept each as one row, `高木, 髙木` and `ヴェネツィア, ベネチア` (JTN-362). No page and no tap looks for such a text. So 高木さん was たかき, with 25
people, as たかぎ with 278 was not found, and チャールズ, エリザベス and ジェームズ answered チャー, リザベス and ジェー. Where the spelling stood alone, all readings were over it: 白居易 はくきょい, はっきょい.

`yarn build:names` writes a row for each pair (`scripts/lib/name-rows.ts`), 744,909 for 743,184 entries, and 28 counts of 863 people have a row of their own again. 1,308 rows were joined, 288 in the spelling and 1,032 in the
reading, 12 of them in both. A reading that is for one of the spellings only stays with that.

- **The first row has the id of the entry**, and each further one 10,000,000 more (`lib/name-forms.ts`). Only the address of a name's page has the id, so links stay good. Table and columns are as before, and the search for names, the
  pages and the taps of builds 27 and 28 were run on the new file: they read it, and find more than in the old one.
- **The search in English finds the first row alone**, or "Genghis Khan" would be ten lines. The page of a name shows its other forms.

Measured with names on, the same code with the old file and the new. On the pages of Tatoeba and the books 263 places change, and each was read: 鴎外, 柳田国男 and 大佛次郎 are whole now, and others lose a second
reading or get the one that more people have. Of 5,400 taps in such names, drawn from 58,385, 201 change, 3 of them for the worse, and of 4,227 random taps one. The file has 117.1 MB for 117.3, and search, page and tap take as long as before.

**Accepted:**

- **坂田三吉, 阪田三吉 and 内田百間 by tap.** The page has the whole name now, but a tap has one kanji, where it had the surname. So it is with 渋沢栄一 and 三船敏郎, which were in the data before: see JTN-251.
- **A place outside of Japan has its first reading only**, 定州 チョンジュ, a town in Korea, also in a book about China. 釋き, a verb, is a name as before, しゃく for えき.

### A name gives way where its letters are other words

2026-12-31, JTN-293. With names on, a tap in その子 answered the name そのこ, 家の前 いえのまえ, 數 かずさき, and もっともこれは the name ともこ. Of 289,826 taps
in books, children's stories and Tatoeba 5,414 answer with a name first. All were labelled:

| per 1,000 taps   | names first | meant | a part of one | not meant | not meant, now |
| ---------------- | ----------: | ----: | ------------: | --------: | -------------: |
| books            |        27.2 |  22.2 |           1.9 |       3.1 |            2.4 |
| children's books |         4.4 |   3.3 |           0.1 |       1.0 |            0.8 |
| Tatoeba          |         8.6 |   7.2 |           0.6 |       0.8 |            0.2 |

A second judge, who did not see the labels, agreed on 93 of 100, half of them from "not meant". Three rules take 158 of the 608 wrong names away (6 more, 働 in 働かねば, went with JTN-287) and one of the
4,436 right ones, 樂 in 山樂や永徳. **The name is then second on the card, never gone.**

- **その, この, あの or どの and a kanji, or a kanji, の and a common second one** (`WORDS_WITH_NO`): その子, 家の前, 丘の上, 栗の木. 119 of 130. Not before a title, その子さん, nor before a kind
  of place, 宮の前駅. The second kanji are a list, as 江の島, 仲の町 and 一の宮 are names.
- **An old form alone, where its new form is a common word** (`tapInOldForms`): 數 is かず, 邊 へん, and 眞の しんの. 21 of 36. This reverses what the section on old forms had decided for 眞.
- **A name in hiragana that is cut out of two words** (`isNameAcrossWords`): ま|たかの, where また crosses its first edge, and もっ|ともこ|れは, where これ crosses its last. 18 of 70.

In running text 40 of 118,258 taps change, 18 in 2,400 sentences of Tatoeba and 22 in 2,400 of books, and 11 in the whole of Bocchan. All 51 were read, and all are better: 栗の木 and 岩の上
are words, and もっとも|この熱さ is no ともこ. A tap makes as many queries as before and takes 6.9 ms for 6.7 at the median in Bocchan and 4.6 for 4.4 in Tatoeba.

**Accepted:** 竹の下, 鵜の木 and 鷹の巣 are words first where they are places, unless a title or 駅, 町, 村, 市, 温泉, 公園, 神社 or ホテル follows. A person 眞, 澤 or 豐 without a title is second too.

**Left for the section above:** 200 of the 444 that remain are one kanji before kana where no word was found, most of them a verb in old spelling, 救 in 救ふ and 思 in 思ひ.

**Still wrong:** a kanji out of a longer word (67 taps), a name inside a compound (51), letters of two words where a particle could follow the name, ともよ in 浅山ともよく (52), and a name in katakana
that is a thing (26). The other 48 are of several kinds.

**Rejected:**

- **Any word that crosses the last edge of the name.** With a particle behind it nearly every name makes one: かに 蟹 in 昨日あやかに会った, みな in 友達まゆみなら, こと in ともことは. Of 5,532 made-up places
  with 40 names it lost 537. Now only れ, り, る, ぶ, っ and ういう behind the name count, and it loses none.
- **Any word that crosses the first edge.** では in 駅で|はるこ and しみ in わたし|みなこ are such words. Only adverbs, conjunctions and pronouns count, and not behind a particle.
- **An old form whose new one is no common word.** 惠 めぐみ and 榮 さかえ are people, and would be 恵 え and 栄 はやし.
- **The name gone from the card.** 眞の顔 may be a person's, and nothing on the page tells.

### A name in hiragana has to have been seen

**The reader starts in automatic mode** (`initialLookupMode` is "auto", and no screen passes another), so a tap is `autoLookupWithOffset`, with names. The counts of
#261 were in word mode, and hid that こ of ことない answered the name ことな.

Any name of three kana or more beat a shorter word. In 25,394 sentences, a sixth of Tatoeba's index, a name in hiragana answered 2,049 taps at 1,182 places, ことは, あるの, いつも, あると
and はみん out of はみんな. Four of them were people: ひろし, あきら, まゆみ and ひろみ. In a sixth of the books it was 4,759 taps at 2,405 places.

Now it has to have been seen, as a surname of two kanji has: people with that reading, in any spelling, at least 20 times (`AUTO_NAME_IN_HIRAGANA_MIN_SEEN`). ひろし was 4,672 times,
はなこ 70, ことは 9, ことな 6, あるの never.

The counts are of people of some time ago, so three kinds stay without them. In some 3,400 places with a seldom name in the samples, almost none of these was false:

- **A name of four kana or more**, みなとみらい and ひたちなか. Nearly every false one had three.
- **What the dictionary lists in kana as a place**, えびの and みくまり. The false ones are listed as given names, but for 火打石《ひうち》. A place in kanji with that reading does not count, as いつも and とみえ have one.
- **A name with さん, ちゃん, くん, 氏, 殿 or 市 behind it** (`TITLE_BEHIND_NAME`). ちゃんと after は, も or と is the adverb, ことはちゃんと, and else the title, ひまりちゃんと遊ぶ. 市 counts before no kanji, as in ここから市役所.

Without the counts, in an older extended dictionary, all is as before,
and without that dictionary there are no names. Name mode does not ask, as somebody wants a name there.

Now it is 35 taps at 27 places, and 257 at 130. By the least count alone, over the same sentences and the first 1,334 places of the books:

| Places left | today's 0 |  10 |  20 |  50 |
| ----------- | --------: | --: | --: | --: |
| Tatoeba     |      1182 |  60 |  36 |  29 |
| the books   |      1334 | 163 |  83 |  57 |

A name hid what word mode has there, はい on the い of 彼女はいつも. So the next section belongs to this one: of the 2,005 taps in Tatoeba that lose a name 81 % began where the
right word begins without it, and 93 % do with it. Most of the rest are the right word inside a longer one of the index, は in ことはできない.

**Accepted:** names of three kana seen too seldom and without a title. Some of them are common today, which the counts do not know: ひまり (2), なのは (3), ゆずは (4), ここな (9), ふゆみ (9), ののか (10), きりこ (10), すみれ (12), ゆりあ (12), まひろ (12), はつえ (13), みこと (15),
せいら (17), いちか (18), かんな (18), ことね (19) and もえか (19). In all 152,364 indexed sentences they are よつば and おしん, and in that sixth of the books おゆみ, まろや, 小山すみれ, 千蔭《ちかげ》 and readings of places, 信濃《しなの》,
美濃路《みのじ》, 熱海《あたみ》, 安土《あづち》 and 青梅《おうめ》. Towns that the dictionary has in kana as given names only go too where no 市 follows: つくば, うきは, いすみ and はこね. なのはちゃんと loses its name.

A second count over other sentences and books, some 251,000 taps, had 1,277 with a name in hiragana. Its most frequent are ことは (9 sightings), ことも, あるの, あると, あるか, ことな (6), はあな, いつも,
はある, ことと, あるま, なるの, なのは (3), あるこ, くると, をその, はつい (1), まいと and はみん, the others with none. So none of them stays. 30 taps are left, with 15 names, and one is a person, たかし.

**Still wrong:** a name that was seen often and is there by chance, かなこ in 愚かなこと (157), しいな in おかしいな (105), うえの for 上の (636) and あそう in ああそう (82). They are not on the list
`SEVERAL_WORDS_IN_KANA`, as かなこちゃん would go too. So is はなんな in 沈黙はなんなんだ, which has four kana, and ひうち in 火打石《ひうち》. Before ちゃんと and さん
a phrase can still pass for a name, あるの in あるのちゃんと見た and ことは in ことはさんかいある.

**Rejected:** 君, 様, さま and 先生 as titles: 75 places in all texts, いつも君, 流すありさま, and no name. 駅, 町 and 村 likewise, ここから駅まで. Any place with that reading: over 400 places, nearly all false. `runsAcrossWords` for names: it changes none of 1,056 places, as ことな begins on こと, and loses れいこ in
れいことあった. A name that is a word and a particle: it leaves はみん, はつい and をその. A name that gives way to any common word: it loses ひろし, あきら and ゆりこ.

### A particle behind a noun, and a word in kana

A span that began on a particle got the points for the start of a run in kana, and the word behind it was charged for a start inside. So taps in 彼女はいつも answered はい, in 彼はとても 鳩,
in 私はこの 箱, in 人がいる 害 and in 彼はまだ 浜, in both modes and since long before.

Now a span that begins on は, が, も, に, で or と behind a noun is none where a longer common word begins on the next letter and ends behind it (`findWordBehindParticle`). A noun is kanji, katakana, Latin letters, digits, a pronoun in kana, こと or もの. The word is one that is written in kana, この, いつも and いる in its forms, or an adverb, まったく. 板 and 互い prove nothing. The span stays where it is a particle, an
expression or an adverb itself: には, でした, にとって, もう, とても. The rule for こと before ない and ある covers は, も and が behind it too:
behind an ending of a verb, る, た, い, な and so on (`KOTO_AND_NAI`), no longer span begins on its と, とは out of 言うことは, and behind た and い none ends on its こ, たこ out of 〜したことは.

| Automatic mode                                                                | before |   now |
| ----------------------------------------------------------------------------- | -----: | ----: |
| The 100 most frequent pairs of particle and word in kana, taps wrong of 2,262 |    136 |    15 |
| 19,045 sentences of Tatoeba that were not looked at before, taps better       |        | 1,939 |
| the same, taps worse                                                          |        |    21 |

The 100 pairs are counted in Tatoeba's index, はその, がある, はとても, はない, はこの, はいつも and so on, and are 30,441 of its 64,156. Six sentences of each were tapped on every letter. In 10,442 lines of
the books 828 taps change, and nearly all of the 436 and more that were read are better. Word mode changes in the same way, and drags do too, as they find their words by taps: of 800 over these pairs 66 change, and one is worse,
それ[はまったく]. A tap asks 162.8 queries for 162.1.

**Accepted:** without a particle a word can begin on such a letter, 去年がんで亡くなった. The last letter of a noun can be drawn to the particle, とは in ロバートはとても and 前に in １５０年前に.

**Still wrong, as before:** a word that is as long as the one behind the particle, はどう (波動), see the next section. A word that is cut elsewhere, 腕 in 結果はどうでした and 賛意 in 友達がたくさんいる. And a noun in kana that is not listed, ハハハ in ははは元気 and 遅配 in ちちはいつも.

**Rejected:** the longer word may be any common one. Then 生姜 cuts でしょうが and 互い 先生がたがいる. And only words of three letters: は and この, まだ, いる, ない are the most frequent of all.

### になった is に and なった, and 終わったらしい no たら

Two causes were left behind the faults that everyday sentences have most. A span may be as long as the word behind the particle: 担う in 医者になった, 食む in 彼はもう, 農地 in 今日のうちに, 似合う in 中にあった. And a span
in kana ran over the ending of a verb: 内容 in 忘れないように, 終わったら and しい in 終わったらしい, 池 in 安いけど.

**Behind a noun a span also gives way to a word that ends where it ends.** の is a particle there too, and basic verbs and adjectives (JLPT N5 and N4) count although the dictionary has them in kanji, よい, くる and つく. A phrase, a particle or an adverb
in kana stays, である and となる, and so does

- a span that is a common word, unless the word behind the particle is on the list `OFTEN_BEHIND_PARTICLE`: なる, ある, いる, もう, どう and some 30 more, the most frequent of Tatoeba's index. Speech leaves particles out, and 俺はなすの苦手, 靴はいて, 薬のんだ？ and 声でかい are 話す, 履く, 飲む and でかい. A word that is
  not common, 鱧 in はむしろ, gives way to any;
- a basic verb even then, できた and のもう. Only はいる, はいらない and はいります are は and 居る or 要る, 猫はいる and 薬はいらない, but not behind a place and what else one enters, 風呂はいる and カフェはいる (`PLACE_TO_ENTER`), and はいった is は and 言った behind a person alone, 彼はいった but 給料はいった.

**No span begins or ends inside らしい, けど or よう behind an ending**, 来た|らしい, ない|けど and つくよ in つくような, and none is an ending with the よう of ように, ような or ようだ if it looks like a noun, 内容, 多様, 供養 (`cutsRashiiOrKedo`, `cutsYou`). The nouns 必要, 重要, 西洋 and
このないよう stay, and so do あたらしい and にくったらしい. いよう stays 居よう behind に, で, まま or 仲良く, 家にいような, and is an adjective and よう in さむいような. てはい is on the list of several words, as 見てはいけない is no 手配.

| Automatic mode                                                                  |        before |           now |
| ------------------------------------------------------------------------------- | ------------: | ------------: |
| になった and になって behind a noun, な answers 担う, Tatoeba (of 1,807 places) |     79 of 120 |             0 |
| the same in the books (of 2,056)                                                |     87 of 120 |             0 |
| the same in Bocchan                                                             |      13 of 17 |             0 |
| はもう (食む), places wrong of 425 in Tatoeba                                   |           382 |      about 16 |
| ないよう (内容)                                                                 |           191 |      about 14 |
| のうち (農地), of 153                                                           |           149 |      about 27 |
| にあった (似合う), of 146                                                       |           134 |      about 10 |
| はどう (波動), of 330                                                           |           289 |     about 205 |
| はない (花), of 790                                                             |           174 |     about 174 |
| がいい, がよい and がよく, of 392                                               |           280 |     about 105 |
| はいい (廃位), of 122                                                           |            78 |      about 20 |
| はいけない (手配), of 403                                                       |            77 |       about 0 |
| A tap, median and slowest 5 %, Bocchan                                          | 6.6 / 19.9 ms | 6.9 / 19.6 ms |
| the same, Tatoeba                                                               | 4.7 / 51.0 ms | 5.0 / 47.0 ms |

The places are those of Tatoeba's index. "About" is reckoned from a sample of 4,800 places, half of them wrong before: of its 2,390 wrong ones 1,050 are mended, and of its 2,410 right ones one is lost, 私たち[は]やむなく, 千早. In running text 219 of 41,496 taps change in 2,400 sentences of Tatoeba,
409 of 75,821 in as many of the books and 209 of 37,349 in Bocchan, where word mode is the same. Nearly all are better; worse are うち|から in お弟子のうちから, 力, and ことのできぬ, 殿. A tap asks 90.9 queries as before in Bocchan, and 81.5 for 81.2 in Tatoeba. `yarn check:tap-consistency` stays at 98.4 %. The running text was counted
before the last two mends (嫌味ったらしい and テニス部はいる); no place in Tatoeba or the books with their patterns changes by them.

**Accepted:** speech without particles that reads both ways. はいる is は and いる behind a noun that is not on the list, 塾はいる？ and バイトはいるよ, and はいって is は and いって behind a person, 母はいってるよ. So is これからいようなんて, as からい is an adjective too, and
もう少しいようなんて. In kana, 手紙のないようで is ない and よう, as in 話のないように, and てはい no longer finds 手配. Rare, and right before: 内容 in kana behind い or な, 面白いないようだった and 大切なないようです, is ない or いない and よう, and
ったらしい behind a noun that ends in the kanji of a frequent verb, 親切ったらしい and 普通ったらしい, is 切った or 通った and らしい. 態度でかすぎ is wrong as before, now で and 貸す.

**Still wrong, as before:** はどうする and はどうした, 波動 with する, and うなった in どうなった. The entry of a word that is cut rightly, 吐く for ついた in
駅についた, 有る for あった in 友達にあった, and 家 for うち in 今日のうちに. 入る for は and 居る in 看板屋はいる.
ったらしい right behind a noun and a verb whose kanji is not on the list, 猫飼ったらしい, but not in 猫を飼ったらしい. And 内容 in しいないように, 強いる.

**Rejected:** any common word behind the particle may cut a span that is as long. Two readers wrote everyday dialogue before they saw the rule, and there it broke 靴はいて, 薬のんだ, バイクのって, 荷物とどいた and 声でかい, all of which were right. And ないよう on the list of several words: it leaves いよう behind, 居る.

### Behind a word that ends in kana too

The rules above asked for a noun in kanji or katakana in front, or a pronoun, こと, もの, さん or ちゃん. Behind はず, 香り, するの and では the code did not see that a word ends, so the same junk stood there: 花 in はずはない, 害 in 香りがいい, 担う in 金持ちになった, 波動 in するのはどう.

**A particle can also stand behind these**, and the word behind it is found as before:

- the words of `WORDS_BEFORE_PARTICLE`, the の of するのは, the く of うまくは, 二つ and doubled adverbs, へとへと. The list is closed, and each word on it was counted, see below. とき is 時 only at the start, or behind a verb, an adjective or の, and not in ふときがついた. Phrases with 気が stay whole, いないと|きがついた, except where 時 is what one says, ときがある, ときがない and ときがたつ (`KI_GA_PHRASE`);
- a noun with kanji that the dictionary has, 香り, 見込み and 待ち合わせ (`maybeNounsBeforeParticle`). It is asked only where a particle and two kana follow, and once a tap;
- for は and も, another particle or the て of a verb: ではまだ, よりはむしろ, 行ってはだめ.

**No span begins inside such a word and ends in the word behind the particle** (`beginsInsideWordInFront`): 気配 in とき|は|いつも, 犬 in きれい|に|して, 野川 in する|の|が|わかった, 苦杯 in ぼく|は|いく. A phrase or a particle of the dictionary stays where it begins with the word in front or is written in kana, でもありません, and so does a word where none that is known
stands behind the particle in it, くもり, のはら, のもう and きがえる. Without this rule the first one broke 30 places.

**はいる is 入る behind all of these but の and a noun**: 窓からはいる, 早くはいります, 二つはいる and 奥にはいる. 全部はいらない and 入院はいりますか are は and 要る now, but not 荷物が全部はいらない and ここには全部はいらない, nor テニス部はいる.

| Automatic mode                                                             |        before |           now |
| -------------------------------------------------------------------------- | ------------: | ------------: |
| Places in Tatoeba's index behind a word that ends in kana, wrong of 11,571 |         1,845 |           788 |
| になった and other forms of なる, 担う, of 664                             |           322 |            72 |
| はない (花), of 166                                                        |           159 |             9 |
| はどう (波動), of 94                                                       |            70 |            12 |
| がよい (通い), of 61                                                       |            48 |             4 |
| にして (犬, 死ぬ), of 175                                                  |            41 |             4 |
| はこの (箱), of 42                                                         |            39 |             4 |
| はむしろ (鱧), of 30                                                       |            30 |             0 |
| になった behind よう, そう and こと in the books, 担う                     |     62 of 120 |     29 of 120 |
| A tap, median and slowest 5 %, Bocchan                                     | 6.6 / 12.0 ms | 6.9 / 12.8 ms |
| the same, Tatoeba                                                          | 4.5 / 15.5 ms | 4.8 / 14.8 ms |

None of the 9,726 places that were right is lost. In running text 54 of 40,840 taps change in 2,400 sentences of Tatoeba, 113 of 75,087 in as many of the books and 56 of 37,349 in Bocchan, where word mode is the same. All were read, and two are worse, 臥する below and 田の面 in 拵えだしたのももう. A tap asks 91.8 queries for 90.9 in
Bocchan, and 82.2 for 81.5 in Tatoeba. `yarn check:tap-consistency` stays at 98.4 %. The text was counted before the last mends of とき and はいる. はいる behind 部 or 院 is not in the texts, and all 106 places in Tatoeba and the books with ときが, ときにな or だとき were tapped again, and none differs.

Places mended behind the words of the list: きれい 42, はず 31, より 30, っぱなし 29, とき 23, ところ 20, つもり 19, いっぱい and ずぶぬれ 14, まま 13, どちら 7, だけ 6, まで 5, など 4 and から 3; behind する|の 196, く|は 37, doubled adverbs 26 and 二つ 16. そう is there for the books, 悲しそうになった, where 5 of 51 change.

**Rejected:** ほど, ため, わけ, ほう, うち, ひとり, ふたり, みんな, ほとんど and よう on the list, as the count mends one place at most by each. And to refuse a span that begins inside the word in front whatever follows: it broke くもり, のもう, きもち and けが, which a reviewer found in dialogue written before the rule was known.

**Accepted:** both readings are natural in お知らせはいる and 荷物は全部はいります, which are は and 居る or 要る now. The が of 寝返りができぬ gives 臥する. In kana, 気になる and 気に入る behind と and a verb or
adjective are 時 and に, だれか見てるときになる and おいしいときにいった, as in そのときになって, which is what the texts have. The のもう of 新しいのもうった is 飲む, as before.

**Still wrong, as before**, counted in all of Tatoeba: 担う in になった and its forms behind other words in kana, かすか, ぐしゃぐしゃ and いくつ, 72 of 664. And a noun without kanji that is not on the list, おにぎりがいい and ねこがいる. For どうなった, とはいえない, がだめだった and よりもむしろ see the next section.

### どうなる is どう and なる, and とはいえない no とはいえ

What was left behind the particles had four causes, and the rules that were there could be asked about each:

- **A span that begins on the second letter of どう, そう, こう or だめ** before なる, でした, でしょう, だった and です: 唸る in どうなる, 腕 in どうでした, 茹だる in どうだった, 目立つ in だめだった. `runsAcrossWords` has it now (`DOU_OR_DAME`).
- **とはいえ and とは言え before ない, なかった and ません** are と, は and 言う, `isSeveralWordsHere`. At the start of a sentence とはいえ is one word whatever follows.
- **むしろ and むだ** are on the list `OFTEN_BEHIND_PARTICLE`, and a word of that list counts though the dictionary has it in kanji. So よりもむしろ and てもむだ have no 揉む. むだけ and むだろ behind a particle are 飲む and 揉む, 酒のむだろう.
- **A form of する behind a word of that list** belongs to it: 波動 in は|どう|する, and also 鱧 in 彼はもうしない and 蓮 in 私はそうする.

And no word behind a particle begins with ん or っ: からだのがんだ is 癌 again, which んだ had taken away.

| Automatic mode, places wrong of those tapped        |      Tatoeba |        Books |
| --------------------------------------------------- | -----------: | -----------: |
| どうなる and どうなった, 唸る                       | 68 → 0 of 80 | 74 → 0 of 80 |
| そうなる, 唸る                                      | 17 → 0 of 21 | 47 → 0 of 80 |
| こうなる, 唸る                                      | 15 → 0 of 17 | 50 → 0 of 80 |
| どうでした, どうだった and どうでしょう, 腕, 茹だる | 28 → 0 of 80 | 22 → 1 of 80 |
| はどうする and はどうした, 波動                     | 11 → 2 of 80 | 32 → 6 of 80 |
| がどうする and がどうした, 画道                     |  7 → 3 of 54 | 19 → 8 of 80 |
| とはいえない, とは言え                              | 21 → 0 of 21 | 20 → 2 of 21 |
| だめだった and だめでした, 目立つ, 愛でる           | 19 → 0 of 80 |  6 → 0 of 72 |
| もむしろ, 揉む                                      | 33 → 0 of 33 |   6 → 0 of 6 |
| もむだ, 揉む                                        | 15 → 0 of 16 |   5 → 0 of 5 |

とは言えない in kanji is 48 → 0 of 50 in both together. Of the places of the two sections above none that was right is lost, of 3,752 and 10,782, and 99 and 77 more are mended. In running text 38 of 41,822 taps change in 2,400 sentences of Tatoeba, 41 of 72,746 in as many of the books and 7 of
37,349 in Bocchan, where word mode is the same. All were read, and none is worse. A tap asks no more queries than before, and takes 7.1 ms for 6.7 in Bocchan and 5.2 for 5.0 in Tatoeba, on a busy machine. `yarn check:tap-consistency` stays at 98.4 %.

**What real 唸る and 腕 lose:** ど, そ or こ stands before うなる 517 times in Tatoeba and the books, and no real 唸る was found among them, nor 腕 or 茹でる among the 572 before うでし, うでい, うだっ and うだろ.

**Accepted**, all in kana and not in the texts: ねこうなる, のどうなる and けどうなった lose 唸る without a particle, まだめだまやき 目玉焼き, 水のむだけど and 薬のむだって 飲む. 安全とはいえまい and 無罪とはいえなかろう give 家 for いえ. 言うまでもありません is までも and ありません, where the tap on で gave でもありません before.

**Still wrong, as before:** 揉む in でもむだだ at the start of a sentence. For はどうしている, そうなんだ, ためだった and そうとは see the next section.

### そうなんだ is no 遭難, ためだった no 目立つ and はどう no 波動

Everyday speech that the sections above left. Again no new rule:

- **はどう, がどう, そうと, どうなん and こうなん** are on the closed list `SEVERAL_WORDS_IN_KANA`. In Tatoeba and the books はどう stands 1,693 times, がどう 359, そうと 665, どうなん 12 and こうなん 10 times, and none was found that is 波動, 画道, 僧徒, 童男 or 硬軟. 波動 is there 16 times and always in kanji.
- **そうなん** is 遭難 only before する in its forms, を and 事故 (`isSeveralWordsHere`). The texts have 遭難 23 times in kanji and never in kana.
- **The second letter of ため, ゆめ, まじめ and 働きづめ** before だ and です is no start either, as that of だめ (`SECOND_LETTER`). Not in ま|ためだって, また and 目立つ.

| Automatic mode, places wrong of all          |      Tatoeba |         Books |
| -------------------------------------------- | -----------: | ------------: |
| そうなん, 遭難                               | 17 → 0 of 30 |  11 → 0 of 22 |
| どうなん, 童男                               |   9 → 0 of 9 |    3 → 0 of 3 |
| こうなん, 硬軟                               |   1 → 0 of 3 |    7 → 0 of 7 |
| ためだった and ためでなく, 目立つ and 愛でる | 11 → 0 of 46 | 19 → 0 of 109 |
| はどうした and はどうして, 波動              | 7 → 0 of 254 | 13 → 0 of 225 |
| がどうした and がどうして, 画道              |  3 → 0 of 53 |   8 → 0 of 87 |
| そうとは, 僧徒                               |   1 → 0 of 9 |   7 → 0 of 24 |

Of the 16,371 places counted before 15 more are mended, and none of the 14,714 that were right is lost. In running text 6 of 41,202 taps change in 2,400 sentences of Tatoeba, 8 of 75,597 in as many of the books and 1 of 37,349 in Bocchan, where word mode is the same. None of these 15 was right before; ten are now, and
five have another wrong answer, 開く on こう in マアこうなんですよ and 何で in そうなんで、ヘイ. A tap asks no more queries, and takes 7.2 ms for 7.0 in Bocchan and 5.1 for 4.9 in Tatoeba. `yarn check:tap-consistency` is at 98.5 %.

**Accepted:** 遭難 in kana before other particles, そうなんのニュース and そうなんが増える, 波動 in kana as games have it, はどうを感じる, and both in brackets, 波動（はどう）, as 邦画（ほうが） before. 目立つ in そのままためだった stays 目立つ, for the sake of またためだって.

**Still wrong, as before:** 目立つ behind other words in め, でたらめだった and 見おさめだった (6 places in all). For やっぱりそう see the next section.

### なりそう is no 理想, nor is やっぱりそう, and いったいどう no 移動

The last letters of a word made another one with そう, どう or こう behind it: 理想 out of なり|そう, 思想 out of 合格し|そう, 出す out of 病気だ|そうだ, 尼僧 out of たしかに|そう, 塗装 out of きっと|そう, 移動 out of いったい|どう. In Tatoeba and the books そう, どう and こう stand 11,565 times behind a letter of kana. Most
of the faults were not adverbs but the そう of appearance and hearsay.

**Now no span begins on such letters and runs into the そう** (`LAST_LETTERS`, asked by `runsAcrossWords`). It is a closed pattern of eleven parts, each with its example, and most name what stands before them. だから and いない themselves stay, and so does a longer word, 赤いじどうしゃ (`SURU_OR_NOTHING`).

| Answer that began on the last letters, in all its forms | Mended | Example                      |
| ------------------------------------------------------- | -----: | ---------------------------- |
| 理想                                                    |    165 | なりそう, やっぱりそう       |
| 思想                                                    |     97 | 合格しそう, 負けしそう       |
| 出す                                                    |     80 | 病気だそうだ                 |
| 尼僧                                                    |     58 | たしかにそう, ためにそうした |
| 競う                                                    |     44 | できそう, 降ってきそう       |
| 誘う                                                    |     35 | よさそう                     |
| 辛い                                                    |     29 | だからそう                   |
| 埋葬, 内装                                              |     42 | しまいそう, いないそうだ     |
| 移動                                                    |     27 | いったいどうして             |
| 塗装                                                    |     20 | きっとそう, わざとそうした   |

Of the 750 cuts that change 737 are right now, and 13 have another wrong word, 付き添う in とびつきそう and 浮かす in どうかそう. In 585 places the letter before the そう has its word too, なり, から and いない. Of the 16,371 places counted before 38 more are mended, and none of the 14,745 that were right is
lost. In running text 4 of 41,554 taps change in 2,400 sentences of Tatoeba, 21 of 76,704 in as many of the books and 32 of 37,349 in Bocchan, where word mode is the same. All were read, and all are better. A tap asks no more queries, and takes 6.7 ms for 6.4 in Bocchan and 5.4 for 5.2 in Tatoeba.
`yarn check:tap-consistency` stays at 98.5 %.

**Rejected:** to ask only for a letter of kana that is no particle before the span. A word ends on い, な, く and う too, and a reviewer who wrote children's sentences first found じどうしゃ lost in 赤いじどうしゃ, 利口 in すごくりこう, 書こう in 早くかこう and the とこう of 食べとこう. And to ask the dictionary for a word that ends there:
it finds とぶ in みかんとぶどう and のり in わたしのりそう. Left out were よく|そう (2 places), いうと|そう (2) and ほど|どう (5), which had 帆 instead.

**Accepted**, all in kana: 競う in みんなできそう and 力いっぱいきそう, 消そう without を in いまけそうか, where 化粧 was the answer, 内装 in 新しいないそう, and 体操 in names, おにぎりたいそうだ.

**Still wrong, as before:** 妄想, 猛攻 and 艨艟 in もうそう, もうこう and もうどう (25 places), as もう itself is the word there. 履く in それはこうして, で候 in 自分でそう, 待たす in またそう and 蓮 in 彼はそうして, where the letter is a particle. 姉妹 for しまい in 忘れてしまいそうだ.

### An answer that is cut out of the words of the page is refused

Letters of two words taken as one were the largest fault of taps, 10 in 1,000 in Tatoeba and about 31 in the books (JTN-285): しょうが 生姜 out of でしょう|が, たこ 凧 out of した|こと, そうい 相違 out of そう|いって. The dictionary has all of these words, so it cannot tell. How
often each is seen can (JTN-288, 2026-12-31).

**Now the page is divided into words by their cost, and an answer in kana that does not fit is refused** (`word-boundaries.ts`). A word costs minus the logarithm of its share in the index of Tatoeba (`word-costs.ts`, 6,676 forms in kana, made by `yarn build:word-costs`). If the cheapest
division cuts through the answer, and the text is more than 3 dearer with the answer as one word, `tapOnce` takes the next one. **It is only a veto.** The division never answers, as it is worse than the dictionary where the two agree (see "DP segmentation of the tap span").

- **There is always an answer.** What comes instead must fit the division. A part of a word, ある of じゃ|あるまい, is taken only if there is nothing else, and one letter only if the division has it as a word. Without either the old answer stays.
- **A word that was not counted is not refused for that alone.** It costs 12 at most, and 15 where it begins inside another word, め of だめだった. A conjunction, particle or expression that the dictionary has as common or as written in kana, or that is five letters or longer and leaves no scraps of the words at its ends, うそのよう but not わ|たしにする, costs 8, または, てもいい and このため. Adverbs are not among them:
  with them なお comes back in お城のような|お住居. One that opens a clause is never refused, それで in それでしょうがなく帰った. A name in kana costs 8 too, ともこ in 昨日ともこと会った.
- **In a text without kanji a common word costs 8 at most.** Tatoeba has 猫, 箱 and 芋 in kanji, so ねこ, はこ and いも were hardly counted. A reviewer found ね|この in ねこのしっぽ and ね|こと in ねことあそぶ. Of 16,823 common words, set in 21 frames of kana such as その…のなまえ and ぼくも…がすき, 814 in 175,276
  places were refused before this rule and the next, and 116 are now, nearly all short nouns behind しろい.
- **A division that leaves a letter over proves nothing**, こわくない in ど|こ|わ|くない. There is a word that was not counted. So is ね or よ before anything but a pause or another particle, and は, が or と at the beginning of a clause or behind その and おおきな.
- **Endings are no cut**: たち behind a kanji, ない of くれない, and なんだ and あった before ろう.

**Judged blind.** 90 books of Aozora were drawn from its list, half of them for children, none used before. In 88 of them 300 of 20,516 taps on kana changed. A reviewer who knew nothing of the change was shown 150 of the places with both answers in random order. The new answer was
the better one in 132, the old one in 12, and 6 were even: 107 had been wrong and were right, 6 had been right and were wrong. After that なんだろう, あったろう and どうしたろう were mended, conjunctions that open a clause, names and common words in a text without kanji were spared, and master got JTN-289, JTN-290, JTN-293 and #312. Of the 300 places 257 are left, and one other
place in these books changes, いう in ばかばかしいうちに, which is うち now. By the same verdicts:

| in 1,000 taps on kana         | better | worse | together |
| ----------------------------- | -----: | ----: | -------: |
| stories for children          |   11.6 |   0.8 |    +10.7 |
| novels                        |   11.3 |   0.6 |    +10.8 |
| Tatoeba, by its index, 19,819 |    3.1 |   0.2 |     +2.9 |

Of the 130 sentences that the reviewer wrote before, 101 were right and 102 are, with none lost. `yarn check:tap-consistency` goes from 99.0 to 99.3 % in automatic mode.

**Words that were not counted** were tapped where they stand in the books: 4,532 taps on 1,600 words, and 1,431 on the letters beside them. 211 of them change, and 19 in an earlier version beside them. Nearly all are cuts. No sound word and no other word with a meaning of its own is lost.

**`LAST_LETTERS` and `SECOND_LETTER` stay whole.** In running text they hardly matter any more, 5 of 35,825 taps, and it was tried to drop the parts that changed nothing at 80 places each. Then ほんとにそうだ was 尼僧 and やはりそうか 理想 in a text without kanji, where these common words are spared. A drag asks
`runsAcrossWords` in places where the veto is not asked, and し|そう and から|そう are two whole words of the division, which it does not refuse.

**Accepted:**

- 太鼓 in たいことは is たい and こと, as 蛸 in 海でたことあそんだ is たこ and こと, and 癌 in からだのがんだ is が and んだ.
- よく in よくうたいます, where うたう was not counted, is よ. Any verb that is seldom written in kana can do that to the word before it.
- うち in もうちっと is も, and かや 蚊帳 is the answer in つもりかや.
- In kana alone the second letter of a short noun behind an adjective: と in しろいいとをまく, し in しろいいしをなげる, も in しろいくもがうかぶ. And と in わたしのむすこといく is といく.
- A page that writes kanji and has a short noun in kana, which is not spared: 赤いはこのふた is は and この, 赤いはこと is は and こと, 祭りのたいこの音 is たい and この. The second letter alone is lost in 小さないもをほった and おやつはいもです, 白いいとをまく, 冷たいいしにすわった, 白いくもが and
  遠いくにから. 早く宿題をだすんだよ is だ and すんだ.
- 体 stands again in あの辺からだろう, for the sake of なんだろう.

**What it does not see:** two whole words read as one, 思想 for し|そう, and a word in kana whose homonym is shown. Nor do the furigana ask it. The marks of saved words did not either until JTN-303, see "A saved word is not marked where it is cut out of others". Of the 294 places that changed in Tatoeba and the books, counted before the marks changed in #319, a saved word was marked where the tap answers it in 82 before and in
116 now. In 68 the page would mark the old word, 角 つの in たつのは if that is saved, where the tap now says の.

**Cost.** The web page's script is 171 KB larger, 7.64 MB for 7.47, as it writes each kana in six letters, and 26 KB as it is sent (brotli), and the iOS bundle 81 KB, 12.86 MB for 12.78. A tap asks as many queries as before, 199 for 200, and takes as long, 7.0 ms in the median of 500 for 6.9. The table is unpacked in 2 ms when the reader opens, not on the first tap. All in Node, with the script of the exported page.

### An answer that is only a part of the word gives way to the whole word

In the count of JTN-285 2.2 of 1,000 taps were too short. いなくなった and るつぼ were mended with the division of the page, and もうすぐ with the lists. Of the rest most had one of two causes (JTN-302, 2026-12-31). `longerWord` asks for them, after an answer that is not refused:

- **The division has a longer word there**, いちいち for いちい 一位, おいで for おい, たまえ for たま 玉, あくまで for あくま 悪魔. The answer must leave a scrap of that word, or the text must be more than 3 dearer with it, or からい in おしおはからい would be はからい. A longer answer that leaves only a letter which is a word counts too: あのよう of あのような, where あのよ あの世 leaves a scrap.
- **The noun is the stem of a verb that goes on**, 書き留め 書留 before た, 駆け出し before た, だらけ before て. The dictionary has both, and the noun as it stands won. Only if the noun really is the stem of the verb found: 集い is none of 集く.

Whatever does not fit leaves the answer as it was. So do は, が, を and も behind a word, どれ|も; か before more kana, いくら|かんがえても and いくら|かわかりますか, but not in いくらかの; たち, 落ちこぼれ|たち; a form of another verb, できましたら; a name with its title, たまえさん; and a word beside one that was not counted.

**Measured:** in Tatoeba, with a table that has not counted its sentences, 37 more of 19,819 taps are right and none is lost. In 88 books that were used for no rule 69 of 20,516 taps change, 28 of them よう that is ような now, as on its last letter. A reviewer was shown the 40 others of an earlier version, which had 69, with both answers in random order: the new one was better in 36, the old one
in 1, and 3 were even.

ごとく itself had 五徳 first, a trivet, and has 如く now (`meant-in-kana.ts`). It stands 593 times in the books, and 五徳 never.

**このような, そのような, あのような and どのような have one answer again**, このよう and so on. JTN-288 had split このよう and あのよう into この and ような and left the other two, which the dictionary has as common. The script took このような apart as two frequent words. The index has it as one, and so has the table now, with このように and そのように.

**Accepted:** はるか in はるかに礼をして is はるかに, whose card begins with "by far". いくら before a word in kana like かのじょ, かがやいて, かにを and かもつ is いくらか, as the second letter looks like a particle. いちいちおどろいて keeps 一位, and かわりにべつの and いくらかとんで the short word, as the text
holds a word that was not counted. In あのようなあばれかた the first three letters answer あの世, as あばれかた was not counted; none of 164 places with このような or あのような in Tatoeba and the books is like that, and あのようなあつい is right.

## Rejected: scoring a kana-spelled kanji word below one the dictionary spells that way

The fourth case above, 敷きこんで, is not the guard. The dictionary has no
敷き込む, and きこんで (four characters, squared: 16) beats 敷き + こんで
(4 + 9), so the boundary lands after the 敷 and the kanji is left outside its
own highlight.

Scoring such a token as one character shorter — `(n-1)²` — fixes it, keeps
あぐらをかいた and もてあまし, and was still not worth shipping. On the corpus
it split longer kana-spelled words into fragments: だまっていれば became
まっていれば, ふくれている became くれている, 申し付けられた became けられ,
構いません became いません, and 居させる became いさせる — nine new wrong spans
against two fixed. The cheap variants are worse: weighting the token linearly
instead loses あぐらをかいた and もてあまし, which are the same shape and are
right.

敷きこんで stayed wrong, pinned as `knownRed` in the fixture with あぐらをかいた
beside it as the case that rules the cheap fixes out. **It is right since JTN-295**: no kana may begin
inside a form, and きこんで begins inside 敷き ("A word that no mark reached").

**It is a dictionary gap, and that is checkable.** The same shape with the
compound present is right:

| text       | compound in JMdict | きこんで painted   |
| ---------- | ------------------ | ------------------ |
| 敷きこんで | no 敷き込む        | yes, until JTN-295 |
| 書きこんで | 書き込む           | no                 |
| 持ちこんで | 持ち込む           | no                 |

So nothing here needs a cleverer rule; it needs the entry. What it also
exposed is the cost of confirmation not being positional: put 敷きこんで and
書きこんで in one sentence and きこんで is painted **twice**, the second time
inside a token that is correct on its own, because the surface was confirmed
somewhere else on the page. That half survives a dictionary fix. Case 37.

### A count cut out of a longer count is not paid

A counted form got its 420 wherever it stood. 五人 won inside 十五人目, 2人 inside 12人,
and a row for 時 would make a tap on 時 in 二時間ほど answer 二時.

A count written with a numeral is now paid only where it stands alone. It is not when the
table holds a longer count from the same start, as 二時 in 二時間. 五人 in 十五人 was not paid
either, and is no answer at all by now: see the next section.

| population, today's table                       | taps   | change |
| ----------------------------------------------- | ------ | ------ |
| `test/corpus/bocchan.txt`, word mode            | 37,411 | 10     |
| the same, auto mode                             | 37,411 | 10     |
| two children's stories                          | 10,197 | 0      |
| every counted form in kanji, and its reading    | 15,108 | 7      |
| every counter reading in kana, on its own       | 9,179  | 0      |
| counts of 12, 15, 32 and 35                     | 4,556  | 110    |
| 17 numbers with 152 everyday endings, sentences | 26,867 | 244    |

`check:tap-consistency` stays at 98.2% / 112.

**Accepted, by name:**

- In a longer count that is no dictionary word, the first digit answers only the
  number: 3 in 3種類, 3代目, 3枚組 and 3倍速, where it answered 3種, 3代, 3枚 and 3倍. The
  rest is then found: 種類, 代目.
- 日 in １５日中に answers 日中 にっちゅう, where it answered １５日. 5日 used to hide it.
- A tap on the counter alone can move from one wrong answer to another: 本 in 十二本の
  from 二本 to 本の, 階 in 12階 from 2階 to きざはし, 枚 in 12枚 from 2枚 to 片, 目 in
  十二番目だった from 二番目 to 目立つ. 7 in 27日 answers 27日, but as 二七日 ふたなぬか,
  where it answered 7日.
- A tap on 三 in 二三度 answers 二三, two or three, where it answered 三度.

**Rejected: no bonus either when a common word starts inside the count and runs one
kanji past it.** It gives 種類 in 2種類 and 番組 in 三番組, and takes the count away
from just as many: 3 in 3年間 and 3回目 answered only the number, and 月 in 一ヶ月間
answered 月間. Nothing in the dictionary tells 年間 from 番組.

### A smaller count is never the answer inside a larger number

Not being paid was not enough. 二人 is a word of the dictionary, so it won in 十二人 without the
420, as ５分 did in １５分 and 千円 in 二千円 (JTN-180). It is worse than a piece: it tells the
reader another number than the page does.

A span is no answer now where it begins inside a number and runs on past it. 二 and 十二 in 十二人
are inside the number and stay. A number goes on from one character to the next where

- both are numerals, but not a digit and then 一 to 九: 3四半期, 2三振 and トップ10一覧 are a
  number and a word;
- a point stands between two digits, 5倍 in 3.5倍. １．一般的 is a heading;
- one is 何, 数 or 幾 and the other 十, 百, 千, 万 or 億: 十人 in 何十人, 数人 in 十数人. 何か in
  万一何か is a word of its own, and so is 数える in 十数える, to count to ten.

A drag has the same check wherever it looks for words of its own, as its walk does not always ask
a tap. So has the walk over names, or 百三本 is the name 三本 in auto mode once it is not the word.

3,487 counts above ten stand before the 30 most frequent counters in Tatoeba and in three
texts, Bocchan among them. By the worst tap on each:

| the count                      | before | after |
| ------------------------------ | ------ | ----- |
| right on every tap             | 1,691  | 1,926 |
| a piece: 2 and 4 in 24歳       | 725    | 969   |
| another word: 人 ひと, 年 とし | 501    | 592   |
| a smaller count                | 570    | 0     |

| population                                                       | taps   | change     |
| ---------------------------------------------------------------- | ------ | ---------- |
| `test/corpus/bocchan.txt`                                        | 39,989 | 26         |
| 4,000 sentences of Tatoeba, as in its index 56,538 -> 56,537     | 67,474 | 14         |
| 11 to 99, 100, 365 and 2000 with 30 counters, a smaller count in | 28,680 | 3,991 -> 0 |

In drags over the same 8,280 counts, 2,017 held a smaller count and none does. In auto mode 1,383 of
11,106 taps on such counts from 11 to 199 did, 22 of them as a name, and none does.
`check:tap-consistency` stays at 98.3% / 100.

**Accepted, by name:**

- 時 in １１時半 answers 時半 じはん, where it answered １１時, twice in Tatoeba.
- The counter left alone is often another word, 人 ひと in 十二人 and 年 とし in 1941年, or runs into
  the next, 代将 in 十五代将軍 and 人目 ひとめ in 十二人目. The count was wrong before it, and the
  next section mends it.
- A word that ends in a numeral or in 数 runs into the count behind it: 一人 in 唯一一人 and 百円 in
  均一百円 are lost. Neither is in Tatoeba or the texts.
- A longer word that begins with a count of a power of ten is lost behind a numeral, 千円札 in 三千円札 and
  万年筆 in 1万年筆. Not 百貨店 in 4百貨店, since the next section.
- 二三人 and 四五日, two or three and four or five, no longer answer 三人 and 五日.
- A heading is taken for a decimal where a count follows its point without a space, 1.3つの理由.
- 万人 in 5万人 and 何万人, which Tatoeba's index has as a word, answers 万 and 人. The word is
  read ばんにん and means everybody.
- 万分の1 in 25万分の1 is 万 and 分の1.

**Not changed:**

- A drag over 二人 alone in 十二人 answers 二人: a drag says where the word ends. A drag for names
  alone is not told what stands before it.
- 数人 in 20数人 stays, where 十数人 does not give it: behind a digit 数 begins 数学 as well.
- Behind a comma or a middle dot, which part the thousands and also two numbers: １００円 in
  １，１００円 stays, for the sake of ３日 in ２、３日 and 2・3日.

### A count that is no word of the dictionary is its counter, with a reading of its own

A tap on 18歳 answered 1, 8 and 歳, on 三冊 三 and 冊, on 12人 the word ひと (JTN-180). The dictionary has 三本
and 二十歳, and stops there. Now the whole count is the answer: the entry is that of the counter, 歳, and the
reading of the count goes with it as `countReading`, じゅうはっさい, which the pop-up shows in the chip that is
for the spelling of the page otherwise. Saving saves the counter. `counts.ts` has all of it.

**The reading** is the number up to its last digit, and what the counter table has for the counter with that
digit: にじゅう and よんさい. 百 changes as 六 does, ひゃっぴき, and 千 as 三, せんびき. Three things are not in the table:

- 分, which the dictionary has from １分 to １０分;
- 番 and 号, number and ばん or ごう, as they never change. In the table 番 would win over 番組 and 番地;
- 人 behind a ten: じゅういちにん and not じゅうひとり.

**Only 27 counters have it**, those whose every count from 11 to 999 was compared with Open JTalk, a reading tool
with rules of its own. じっ and じゅっ, しち and なな were taken as equal. They are the 30 most frequent counters without
日, 時 and 月, whose counts the dictionary has. Of all 230 readings of counters 96 differ from it somewhere, and some
rows are wrong, 千株 せんしゅ. In 2,000 only 階 differs. Against the readings that people gave to sentences of Tatoeba
1,732 of 1,809 are the same, and the rest are slips and variants, きゅうねん and くねん.

夜 や is one more since JTN-270: 第一夜 had だいいち and よる, and 二夜 に and よる. 十六夜 いざよい, 一夜, 百夜, 千夜 and 一夜漬け are words and stay. 今夜 and 深夜 have no
number. 今一夜 is いま and いちや, where いまひとよ is right, and had よる before. With it 数 is すう before any counter where the dictionary has no word,
数夜 and 数台, where it was かず: 8 of 377 places in the same texts, all right now. 夜中, 夜間, 夜勤, 夜景 and 夜行 stay
words behind a number, 万一夜中に. With names on 数本 is still かずもと and 数代 かずしろ, names of the table.
**Accepted:** a number and 夜 that only meet are a count now, 12/31夜, 朝二夜一, and 唯一夜遅く as 唯 and 一夜. In 万一夜になったら 夜 has や. The texts have one, the number
of a note. A rarer word in 夜 is cut behind a number: 第二夜戦, 第二夜話, 第三夜会, 3夜更けに, and 夜食, 夜遊び, 夜桜 and 夜明け方.

**It is no count, and stays as it was,** where

- the dictionary has it: 二十歳 はたち, 110番, 三本, 2年生. Such a word is now the answer on every character of the
  count, also on 歳 of ２０歳未満 and 年 of 高校2年生, where 歳未満 and 年生 were;
- a common word begins in the counter and runs on in kanji: 番組 in 3番組, 年度 in 2020年度, 年代 in 1990年代. But
  目, 中 and 頃 are of the whole count: 十二人目 is not 人目 ひとめ, 10人中 not 人中 ひとなか, and 2005年頃 not 年頃
  としごろ. Counters and suffixes are no such words, so 1995年 is counted in 1995年生まれ and 15分 in 15分間. The word
  begins at the start of the counter: 月間, monthly, is none in 六ヶ月間;
- the number is not all there or not one: 何百人, 何一人, 数10人, 3.5倍 and 1・25倍, 二三人, 40分の1. But 数 is of 日数 in 日数四週間,
  which is counted;
- it is the rest of a range, 五歳 in 十四、五歳, which is fifteen. The number before the comma is above ten and the one
  behind goes on from its last digit: 二、三人 and 10、11人 are counts. 三人 in 十二、三人 and 七日 in 十六、七日 are no answers
  there either, though they are words. 五 is, and 歳, and 人 as にん and not ひと. 日 there is ひ and 時 とき, wrong as
  before, for they are none of the 27. 一九九五、六年, 一万二、三千円 and 十四、五万円 are ranges as well, 四、五万円 is not;
- 分 stands behind 第, as in 第2分団 and 第2分隊, since minutes are not numbered so;
- it is a name that people were seen with at least three times, in auto mode: 八代 やしろ comes first and はちだい
  second. 五十人 いとひと is a name nobody was seen with.

**The number may stand in any writing** (`numberInKanji`): 1,500円, 10000円, 3万人, 8千円, 1億2,500万円, 一九四五年, 二〇一〇年,
三〇万円. Kanji by place are a number with 〇 or if there are four. 二三 is two or three, and 八五年 can be a year or 85 of
them, so both stay as they were. 万 changes a counter as 千 does, いちまんぼん, and 億 one that does not change after 六. 億本
has no reading, nor has 千階, which was せんがい before, nor a number with 兆, nor 五〇〇円 in 一、五〇〇円. 五万分一 is a fraction.
Of 650 such counts four differ from Open JTalk, which has いちまんぼん but じゅうまんほん. In Tatoeba, the texts and the 147
books, 883 counts are written so. 684 change on a tap, each to the whole count. 二〇〇〇年代 and 一九四〇年度 stay in pieces, as
1990年代 and 2020年度 do. 三〇五号室 is 三〇五号 and 室, and 号室 is not found on 号 there.

**In a drag** two counts of one counter are both shown, 18歳と19歳, though they are one entry. A suffix that begins in
the count follows it, 6年 and 年生, 15分 and 分間, or the rest is a word of its own, 生 なま. Not where a
longer word begins behind the count, 1995年 and 生まれ. Of 5,225 drags over a count and what follows 1,117 change, and in drags over
1,737 sentences with two counts or more no count is lost that was there.

**No word ends inside a number in digits**, 第2 in 第21回, nor in a drag inside a count, 中3 in 50人中3人. 100人中15人 is
100人, 中 and 15人.

**A word that is no count is whole again behind a number:** 千葉 in J2千葉, 百貨店, 万博, 億万長者. The section above
refuses a span only where a counter follows the power of ten. The dictionary tags most counters, `UNTAGGED`
has the others. Of its 764 words that begin so 394 are free. 葉 counts leaves, but 千葉 is the place.

| taps, by the worst on each count                               | before | today's table | corrected table |
| -------------------------------------------------------------- | ------ | ------------- | --------------- |
| 3,174 counts above ten in Tatoeba, right                       | 1,757  | 2,883         | 2,959           |
| 313 in the three texts, right                                  | 169    | 252           | 257             |
| 5,057 counts up to ten in a quarter of Tatoeba, one whole word | 4,097  |               | 4,995           |
| 1,270 in the three texts, one whole word                       | 1,111  |               | 1,253           |
| a smaller count, in these and in the 8,280 made ones           | 0      | 0             | 0               |

Of 67,474 taps on 4,000 sentences of Tatoeba 62 change, as in its index 56,553 -> 56,568. Of 39,989 in Bocchan 31
change. `check:tap-consistency` stays at 98.3% / 100. A tap takes 5.69 ms, was 5.64, and asks the database nothing
more on ordinary text; on a count 5.32 ms, was 5.27. 円, 秒, 世紀, 時間 and 週間 wait for the corrected table.

**Accepted, by name:**

- The character behind a count can still answer a word from inside it, as before: 年生 on 生 in 1995年生まれ, 本の on の
  in 10本の.
- 年後 in 10年後 and 年末 in 2011年末 stay as they were, as words of their own, and the number with them.
- 八代市 is はちだい and 市, in auto mode as well. The name 八代 did not win before 市 either, where 八 and 代 were.
- A word that only looks like the rest of a range is lost, 三角形 in 問12、三角形 and 四国 in 六十三、四国, and 2月 in
  11・2月. None is in Tatoeba or the texts.
- 三点五倍 shows 三点, points scored, and 1/2個 2個. Neither is in Tatoeba or the texts, 四点二光年 is once.
- ３時間目 answers ３時間 on 時, where it answered 時間目. 目 is of the whole count, as in 十二人目.
- In a drag 十一番目の玉 is 十一番 and 目の玉, the eyeball, and １０秒でいいから falls to pieces behind １０秒. Three times in all.
- 16分音符 is じゅうろくぶ, and the count in it じゅうろっぷん. The kanji 十六分音符 is a word. 十三本 is counted in 十三本町,
  and so are other names of places that are no names to the dictionary.
- A drag over １０年ぶり gives １０年 and ぶり, where it gave 年ぶり, an expression and no suffix. So with 番線.
- 五十 in 五十年 and 二 in 二歳 are no answers of their own any more. Tatoeba's index has them so four times.
- 十字路 and 千代田 are still cut behind a number, as 字 and 代 count.

**Rejected: a tap on the number answers the count also where a word begins in the counter**, 五 in 五年後 as 五年, not 五. It mends
that tap, but 3 in 3番組 is 3番 then and 2020 in 2020年度 2020年. A drag, which goes by the taps, gives 2020年 and 度 たび, 三個 and 所で, and
5年, 後日 and 本 for 5年後日本. On 6,007 counts 33 taps and 34 drags changed.

### No word stops inside a number in digits, ５０ in ５００

A tap on the 5 of 定価５００円 answered ５０ ごじゅう (JTN-252). ５００ is in the dictionary, but only ５０ is marked as common, so ５０ won wherever a tap reached it behind another word. 円 is no counter in today's table, so no count helped. The same for ６００ to ９００.

Two digits or more that a further digit follows are no word now, for taps and drags (`stopsInsideDigits`). What ends with the number
is a real part, and stays: １５００ is no entry, and a tap on its last three digits answers ５００, where it was １５, ５０ and ５００. A single
digit stays as well, as a number of which no part is a word would have no answer else.

A １ alone answered ワン, which is spelled １ in the dictionary, while いち is 一 first. It is いち now.

On the 4,042 numbers of three digits or more and lone １ in the texts, the books and Tatoeba 918 taps change with today's table: 330
from ワン to いち, 88 from ５０ to ５００.

**Accepted, by name:** the front of a number that is no entry answers digit by digit, １ in １５００, ２ and ０ in ２０００, １ and ９ in １９４５, where
it was １５, ２００ and １９. Neither is the number. A number alone needs an answer of its own, as 一九四五 does. A drag shows each entry once, so of 105 behind 155
only ０ is left. A selection of ２０２６ before 年 is ２, ０ and ２６, it was ２０ and ２６. １８９３ without a counter has 893 やくざ on three digits;
none is in the texts.

A selection of exactly ５０ in ５００ still answers ５０ first and ５００ under it: a drag says where the word ends.

**Not taken: no digit of such a number answers.** １５００円, ３６５日 and １９４５ then have nothing at all, and a drag over ２０００ is empty.

### ６割る２ has no 割 "tenth", ３００円しない no 市内, and 一文字 is no count

Three things that look like a count (JTN-299).

- **割 before る or れ** is of 割る or 割れる: a number is divided there. The page had ６割[ろくわり]る２, and a tap on 割 answered ６割.
  It is 割[わ]る now, for taps, drags and the page (`endsInsideDivision`), and the number is read as before a counter, 四[よん]割[わ]る.
- **する behind a sum** is a word of its own, "costs" (`joinsSumAndSuru`). ３００円しない was found as a form of 円, as 勉強しない is of 勉強, so a
  tap on しない answered 円, and a drag over ３００円しない went on with 市内, over ３００円した with 下 and over ３００円します with 知る.
- **一文字 in kanji** is いちもんじ, a straight line, with counters on too (`WORDS_LIKE_COUNTS`). The counter table has ひともじ for it since it
  has 文字. All 14 in the books are the word, 真一文字に and 一文字笠 among them. １文字 in digits stays a count.

Measured on all 26 sentences of Tatoeba and the books that have one of these, at each character, names and counters off and on: 42 taps, 48 drags and
22 pages changed. In 900 other sentences with a number, 円 or 割, none of 63,842 taps, 5,621 drags and 3,600 pages did.

**Accepted, by name:** a tap on the 4 of 4割る6 answers し, as on any 4 that stands alone. A drag that begins inside the verb, ４万円し<ました>,
answers 知る, ない 市内 and た alone 下. It was 円 before, as wrong, and nobody is known to select so. 一文字ずつ, one character at a time, is いちもんじ too. It is in none of the texts.

**Left out:** 割 before っ, as ３割って多い is a quotation and 茶碗を２割った no way to write it. And no rule for every counter that is a word: 四位, 七段 and
三筋 are right as counts, and 53 spellings of the table are another word in the dictionary.

**Not done:** する behind other counts, 一時間しない and 二回した, still answers the count on the tap.

### 2時 is two o'clock before it is a four-hour watch

Where two words are written like one count, the headword spelling decided: 二時 is the
headword of ふたとき, an old measure of time, and 二分 of にぶん, a half. The dictionary
spells the hour and the minutes with digits, ２時 for にじ and ３分 for さんぷん, so they
lost to a word that is spelled in kanji only.

Such an entry now comes first where the page writes the count in digits, and in kanji
for 時 alone. Four things keep it narrow:

- The span has to be exactly the count. 三分した is a longer span, "divided in three",
  and stays さんぶん.
- Except for 時, an entry the dictionary marks as common gets nothing. いちぶ is common and
  spelled １分 too, so 1分 would go back to it from いっぷん. The price is that 2度 stays
  ふたたび and 27日 ふたなぬか.
- 分 before の and a number is a part of something, never minutes. 4分の1 and 4分の3 stay
  しぶん, 2分の3倍 stays にぶん, and 3分の間 and 5分の休憩 are minutes.
- A bare numeral is no count: 0 stays れい.

Tried on the 3,551 ways to write the dictionary's 1,214 spellings with digits, in digits
of both widths and in kanji, 12 change:

| written            | was                 | now                                  |
| ------------------ | ------------------- | ------------------------------------ |
| 二時, 2時          | ふたとき            | にじ                                 |
| 1時                | ひととき            | いちじ                               |
| 1分, １分          | いちぶ              | いっぷん                             |
| 2分, 3分, 4分, 7分 | にぶん, さんぶん, … | にふん, さんぷん, よんぷん, ななふん |
| 5分, 9分           | ごぶ, くぶ          | ごふん, きゅうふん                   |
| 1押し              | ひとおし            | いちおし                             |

1時 changes in half-width digits only. The dictionary spells いちじ 一時 and １時, and
ひととき ひと時 and 一時. The lookup compares the characters as they are written, so 1時 was
a spelling of neither, the two scored the same and ひととき happened to stand first. 一時
and １時 answered いちじ before and still do.

On running text little moves. Of 37,411 taps in Bocchan 8 change, all in 二時間, two
hours: 二時 goes from ふたとき to にじ, wrong before and after. Of 10,197 taps in two
children's stories none change, and of 9,154 selections in the same texts none either.

**Accepted, by name.** With digits a number of 分 is read as minutes. It can
also be a tenth, a rate, a length, a division or, as 5分, "even", and in those senses the
right answer is now wrong. The senses are the list; the texts are examples:

| text                                                            | was                | now                          |
| --------------------------------------------------------------- | ------------------ | ---------------------------- |
| tenth or rate: 3割5分, 年利5分, 38度5分, 5分の入り              | ごぶ               | ごふん                       |
| the same: 2割9分, 36度9分                                       | くぶ               | きゅうふん                   |
| the same: 36度1分, 1分の狂いもない, 金利1分                     | いちぶ             | いっぷん                     |
| even: 勝負は5分だ, 5分の星, 5分と5分                            | ごぶ               | ごふん                       |
| length: 1寸5分, 2寸1分, 5寸9分                                  | ごぶ, いちぶ, くぶ | ごふん, いっぷん, きゅうふん |
| division: 天下3分の計, 2分割 and 3分割 selected as 2分, 3分     | さんぶん, にぶん   | さんぷん, にふん             |
| part of a word that is selected: 5分引き, 5分粥, 5分袖, 9分通り | ごぶ, くぶ         | ごふん, きゅうふん           |
| a fraction with a space or comma in it: 4分の 1                 | しぶん             | よんぷん                     |
| もう1押し足りない                                               | ひとおし           | いちおし                     |

2 in 3割2分5厘 was wrong as にぶん and is wrong as にふん; it is にぶ. Words with an entry of
their own keep it: 3分の1, 5分咲き, 腹8分. In full-width digits
only １分 changes, so １分の狂いもない is lost there too. The others gave these answers
already, and ４分の１ is still よんぷん, as before. A pause of minutes before a word that
begins with a numeral, 4分の一時停止, is taken for a part and stays しぶん.

**Rejected: the same in kanji for minutes.** 四分の一 is a quarter and would answer よんぷん,
four minutes. The rule for の and a number would keep the fractions, but not a
division without する (三分に分ける, 三分割, 四分割, 天下三分の計), tenths (八分通り, 八分の入り,
七分咲き) or rates (年利九分), each an exception by name. In kanji those are the usual
spelling, in digits the minutes are. 三分 and the other minutes in kanji answer as before.

**Rejected: the counter table's own reading first.** It made 一行目 いっこう, because the
table has 行 only as a party of people.

**Rejected: 1時 is the dictionary's １時, for every count.** The lookup does not know that
the dictionary writes digits in full width, so ２度 answers にど and 2度 ふたたび. Treating
the two as one spelling mends 2度, 27日 and 29 as well, but makes 1日 ついたち, as １日
already is.

### Furigana has one reading over a whole count, whatever the counter setting

The page showed 18歳 as １ いち, ８ はち and 歳 とし, 三冊 as 三 and 冊, and 二時 as ふたとき (JTN-180). The setting for
counters did not mend it: it added readings for the counts up to ten that the table has, and they stood in longer ones
as well. Now the furigana reads a count with the functions that a tap has, in `counts.ts`: １８歳 じゅうはっさい.

**The two settings ask only when it is shown.** With counters off a count follows the level rules, like any other word.
With counters on it is always there. The reader hands over the extended database in both cases, since the table is in it.

- **The level of a count is that of its counter's entry**, the entry a tap gives: 歳 N3 for １８歳. A count that the dictionary
  has as a word keeps its own level, if it has one: 二十歳 N5, but 十本 has that of 本.
- **A word of the dictionary is read as the word**: 二十歳 はたち, 十分 じゅうぶん, 三本, 2年生. Of two readings it is the first,
  七人 しちにん, but はっぽん goes before はちほん and じゅっかい before じっかい. With counters on a word in kanji is always
  shown only if its reading is that of a count, and はたち is none. In digits, 20歳, it is always shown. In kanji 四分 stays しぶん, a quarter.
- **The clock and the month** are read as the count in digits, ２時 にじ and 5月 ごがつ, and 二時 is にじ in kanji too. １時に is not
  一時に いちどきに.
- **A name wins only if the name setting is on** and people were seen with it at least three times, as for a tap: 八代 やしろ. 五十人
  いとひと is a name nobody was seen with.
- **What goes on behind a count** has the reading it has there: 生 せい in 6年生 and 間 かん in 三年間, taken from 年生 and 年間.
  A longer word wins, 生まれ in 1995年生まれ. A common word that begins in the counter wins over the count, as for a tap: 年度 in 2020年度, and 年間 in 七年間, where 七年 is no word as 三年 is.
  Not if another common word begins inside it and runs further: 45人生徒 is no 人生, nor 7年長生き 年長.
  It has to be more than a particle: 度に, たびに, does not cut 年度 in 2020年度に. In the same way 後日 is none in 5年後日本, nor 間取 in
  16年間取り引き.
- **後 is ご and 間 かん right behind a length of time**, 二日後, 六ヶ月間, 半年後 and 一時間半後, also before a particle: 五分後で, 五分後から. 後ろ, 後半, 間隔
  and 間違える are longer words. Behind 番, 人 and 代 nothing is said, 一番後ろ. A tap and a drag have the same rule, `suffixBehindTime`,
  where they said のち, あいだ, and 月間 for 六ヶ月間. In 二日後に the に is a word of its own
  then, also in a drag, where どんな behind it was にど and んな. Not には and にも, nor にわたって behind 間.
- **A word that ends in a whole number keeps it before a word that begins with a counter**: 第二本部, 日本一人気, 唯一人間. Otherwise
  the number is of the count or word behind, 第 and 二回, 唯 and 一人, 第 and 十五 in 第十五年度, 今 and 一人前.
  In 同一種類, 統一年度, 均一 and 単一 the 一 is always of the word.
- **A word that the level rules hide shows nothing**, also not the reading that its first kanji has behind a count: 生 せい in
  1995年生まれ. The figures below are with all levels on, so such a case does not show in them.
- **Behind 第 it is always the count**: 十八番 is おはこ, 第十八番 is not.
- **A count is not cut out of a longer one**, by the rules a tap has: 3時 in 3時間 and 二世 in 二世紀末. No word ends inside one:
  第2 in 第21回. So the renderer looks at what stands before and behind.
- **A number in digits is composed**, 12 じゅうに and not 一二 いちに.

**A number that is not read with its counter keeps a reading, and the counter gets its own**: 何百 なんびゃく and 人 にん, not ひと. The
number is read as in a count, 四 よん in 四分の一, where the word 四 is し. Taking the pieces away was measured and
rejected: they are frequent, 何百人 and 数百年, and nearly always right.

**Where the number itself falls into pieces, its end keeps the count**: 五 and 六匹 ろっぴき in 五六匹, 十 and 何人 in 十何人. The last digit is
read with the counter as it is alone. Only 一人 and 二人 are not, にん in 一二人 and 十一、二人. A tap has no answer there, as a part is no
count, but a page shows both parts. The first version refused these as well and showed 匹 ひき and 何 なに with counters on, where
`master` was right. The figures below do not see it, since they leave out numbers that cannot be read whole.

This also holds for 円, 秒, 世紀, 時間 and 週間, which have no row until the next dictionary release. 三円 is 三 and 円, and
the row makes it one reading without a change here.

Every count of 27 counters, in the three texts and a quarter of Tatoeba, and in the 147 books. Asked with the
reader's own options and digits in full width. A reading is wrong if any part of it is:

| wrong readings                  | before | today's table | corrected table |
| ------------------------------- | ------ | ------------- | --------------- |
| texts and Tatoeba, counters off | 905    | 20            | 3               |
| texts and Tatoeba, counters on  | 751    | 20            | 3               |
| books, counters off             | 1,535  | 16            | 2               |
| books, counters on              | 1,219  | 16            | 2               |

"Before" is with today's table. With names on the figures are the same but for the names below. In
another 48 places ２ヶ月 had no reading over its number at all, as a digit before ヶ was not looked at. Now one has none, 〇〇〇年.

Every other reading of a third of the books, an eighth of Tatoeba and the texts was compared as well: 1,965 sentences
change with counters off, 1,443 with them on. With them on 38 readings over a count go. They are fractions, a piece of 一〇五行 or 221年間, and 七年 where 年間 is
the word.

Of 1,952 places with 後 or 間 behind a count, 326 taps and 433 drags change, all to ご and かん or in the words behind them:
日本 is whole in ３日間日本に, where 間日 was まび. Of 43,084 taps on 18,000 counts the others that change are on 〜ヶ月間, 個月, 數 and
日数四週間.

**Accepted, by name:**

- Fractions lose よんぷん in ４分の３ and しぶん in 四分の一. They are よん and ぶん now, in 15 places. The measurement had those minutes
  as right, and they were not.
- 八世紀 with counters on is はち and せいき until the dictionary release, in five places. It was right by accident, from the count 八世
  はっせい and 紀.
- 四時間 and 九時間 are よん and きゅう until then, where よ and く are right. They were よじ and くじ before, with 間 あいだ behind them.
  四円 is よん and えん, and was し.
- With counters on, the counters that are not among the 27 lose their sound behind a longer number: 48巻 was 4 and はっかん, and is
  48 よんじゅうはち and 巻 まき.
- A reading that the user pinned to 歳 or 人 alone is not used inside a count, as in any longer word. One pinned to 18歳 is.
- 一枚一枚数が gives 枚数 its 数 すう, where it is かず. A name that begins in the counter is lost, 内村 in 九年内村.
- 八代 as a count is はちだい with names off, and with them on 八代 is やしろ also where it is the eighth.
- 十四 in 十四、五歳 is still じゅうし, the word.
- A count longer than ten characters stays in pieces, as every surface does.
- 唯一人生き残った is 唯一 and 人生, and with names on さん二人出立 さん二 and 人出, as before (JTN-252). **Rejected: asking whether the word behind
  is itself cut**, as 生き残る cuts 人生. It mends the first, but 人並 in 唯一人並み is cut by 並み, 年会 in 唯一年会費 by 会費, as the check asks
  only for common words in kanji and so misses 人並み and 年会費. Of 4,874 ends of sentences put behind 唯一, 日本一 and the like 20 changed, 18
  for the worse.
- A count that crosses markup stays in pieces, １<b>８歳</b>.
- 三年後期間 is 後 and 期間, 1990年後半ばかり 後 and 半ば, as before, and 第一人物 is 第 and 一人物. None is in the texts. A drag over exactly
  後に behind 二日 gives ご and に, and のちに last.
- A reader with names and counters off and rules for words on sees the page repainted once when the extended dictionary
  comes, as one with names on did before. Without it the page opens at once and has its counts in pieces.

**What it costs.** Three pages of text, as the reader builds them at once, median and worst of 20, both versions in turn in
one process, in ms:

| page                         | `master`      | now           |
| ---------------------------- | ------------- | ------------- |
| Bocchan                      | 124.6 / 141.9 | 126.0 / 143.2 |
| with ruby of its own         | 115.1 / 125.5 | 112.7 / 122.6 |
| nothing but dates and prices | 108.5 / 112.0 | 97.7 / 102.9  |

The first version took half as long again on the last. Three things keep it down: the text before a surface is looked up only
for a surface with a number in it or a counter in front; the table is asked once for each counter as long as the
dictionaries are the same; and a run of digits is extracted from its first digit only, not ９０年 from １９９０年.

**An error in the extended database** leaves the counts in pieces, with a warning in the log, and the table is asked again
for the next words. With counters on a broken table still keeps the page from being built, as before. In the first version the book did not open.

**Not changed:** 四五日 is し and いつか, where it is しごにち. 五分 in kanji is ごぶ, also in 五分間 with today's table.

### A reading stands over the kanji only, かね over 金 in お金

A word of the dictionary that begins in kana had its reading over the kana as well: お金 おかね, その時 そのとき, って言う ってい, フランス語 フランスご (JTN-266). In
print it stands over the kanji, and the kana behind them were left free already, た over 食 in 食べる. Now those in front are too, `withReading` in
`furigana.ts`, which writes every ruby that the reader adds. This is decided for the look of the page. What is looked up and how a word is read does not change.

- **Only where the reading begins with the kana as printed.** カ所 is かしょ, クモの巣 くものす and ユーザ名 ユーザーめい: there it stays over the whole word.
- **Kana between two kanji stay under the reading**: お and 茶を入 ちゃをい in お茶を入れる.
- **The ruby knows its word**, `data-front="お"`, as three things are about the word and not about the kanji:
  - **A mark.** The matcher takes the reading of a word from the page. With かみ over 上 a saved 上がる lost its mark in お上がり, where it is お上 おかみ that is shown.
  - **A tap on the reading** begins at お, as before. Else one word in nine had another answer, 願いします for お願いします.
  - **A long press**, on the お, the 金 or the reading, is on お金 おかね. So a reading pinned to その後 before is still found, and is shown as ご over 後.

In every setting of names and counters, on 14,772 lines of Tatoeba, Bocchan and other books: 3.3 % of the readings move, 2,435 of 73,252. No line has another text or another
full reading, and putting the kana back gives each page as it was. With names off and on, the marks of 8,586 saved words and of all common ones are the same on 1,116 pages.
`yarn sweep:render`: 77 of 100 chunks change. 28 readings stay over kana, as they are spelled in another way.

**Accepted:** a reading that is longer than its kanji makes room on both sides, and has fewer characters under it now, はなし over 話 in お話. That is a width of
some 50 characters in 395,000. A line can end between お and 金, as between any two characters.

**Accepted, by name:** a few words have a reading with kana that are not printed and that is not seen by its first letter. Then these stand over the kanji too: さ中 has
いちゅう over 中, from さいちゅう, トロイ戦争 アせんそう, データ階層 のかいそう, けつ持つ をも, だだ捏ねる をこ, けも耳 のみみ and ささ雪 めゆき. None is in Tatoeba or
Bocchan. ー and ん, ユーザ名 and お礼 おんれい, are seen, as no reading of a kanji begins so.

### Furigana reads every spelling of a count

四頁, 4頁 and ４頁 on one page went into a map that kept only the last, so the others
got no counter reading: 1,866 of 2,728 forms in kanji, on a page that also has the
form in full-width digits. None is missed now. The furigana of 55,582 surfaces from
Bocchan does not change.

Each spelling now reads the same as it does alone on a page. That fills gaps, and it
also replaces the dictionary reading that a missed spelling fell back to. With two
spellings of one count on a page, for 1 to 9 and every counter, 5,028 of 13,392 gain
a reading and 665 change theirs. That is with the kanji form first on the page; in the
reverse order it is 5,634 and 237. Most get better: 三羽 みつば to さんわ, 八本 はちほん to
はっぽん, 四代 よつよ to よんだい. **Some common ones get worse**, because the table's first
row for them is a rare reading: 5日 いつか to ごにち, 2度 にど to ふたたび, 3度 さんど to
みたび, 1種 いっしゅ to いっくさ, 1箱 ひとはこ to いっぱこ, 1袋 ひとふくろ to いったい, 1行
いちぎょう to いっこう, 3階 さんがい to さんかい, 3重 さんじゅう to みえ, and likewise other
numbers of 度 (1度 ひとたび, 4度 よたび, 5度 いつたび) and 種 (2種 にくさ, 3種 さんくさ). A
page with only one spelling showed these before, so the cure is in the table.

### A reading the user pins, for one book, over everything the dictionary says

**Taken 2026-10-01**, as
[furigana-pin-plan-v1.md](furigana-pin-plan-v1.md).

Some readings no ranking settles. 杏子 is きょうこ in the novel Sam is reading
and the apricot in the next one; frequency got the automatic answer as far as
it goes (above) and cannot go further, because the page carries no evidence
either way. So the reader asks: long-press a kanji run, choose from every
reading the dictionaries know, and that book remembers it.

**The key is the kanji run as the page spells it** — the base of the ruby the
press landed in, or the run of kanji around the character under the finger. Not
an entry id: an id cannot say "show no furigana here", cannot hold a reading no
entry carries, and is not what the user pressed. The value is the reading, and
the empty reading is that suppression.

**A pin ignores the furigana settings.** Names are off by default, so a pinned
name reading that obeyed the filter would do nothing and look broken.

**The picker offers; it does not choose.** Nothing in `furiganaReadingCandidates`
filters a reading for being unlikely — that is the whole reason the user is
being asked. What it does do is rank, and the one rule there matters: **a name
reading leads only where the spelling has settled on it**, by the same two
thresholds `isDominantNameReading` already uses (a 0.6 share of at least 5
sightings). Without that floor every spelling that is also somebody's surname
leads with the surname, and the first row is what the sheet preselects:

| run  | first candidate without the floor | with it  |
| ---- | --------------------------------- | -------- |
| 杏子 | きょうこ (26 of 33)               | きょうこ |
| 後味 | ごみ (surname, uncounted)         | あとあじ |
| 大人 | やまと (1 sighting)               | おとな   |
| 一日 | いちひ                            | いちにち |

What the floor costs is 高遠: たかとお in 4 of 4 sightings, settled but under
the minimum of 5, so the picker leads with こうえん — 高遠 is also a word — and
たかとお is one row below it. Raising the floor to catch it would let a single
sighting decide, which is what the floor exists to prevent.

(**Corrected 2026-10-02**: this paragraph used to say the resolver still read
高遠 as たかとお. It does not, and had already stopped when the sentence was
written — `resolveFuriganaBatch` answers こうえん. The reason is the ordinary
scoring, not the multi-type hole recorded under "Rejected" below: with its
`surname` term restored 高遠 reaches 83, still under 90, because four listed
readings earn nothing on the question of whether a name is what is on the
page.)

**Every kana row of an entry is offered**, not the first: 今日 is きょう,
こんにち, こんち and こんじつ, and the one the resolver picked is exactly what
is being overruled. Katakana stays as written — 煙草 really is タバコ. What
JMdict's kana column holds that is _not_ a reading is refused: 16,774 rows
carry a non-kana character (粁 is listed キロ・メートル, and the interpunct
U+30FB sits inside the katakana block), 日 carries んち from a compound, and
JMnedict lists 日 as the place name にっ. The four single-kanji forms ending in
っ — 叱, 𠮟, 突, 吹 — go with them; each is a reading that only exists inside a
compound.

**Accepted limits**, each pinned by a test:

- JMdict restricts some readings to some spellings (`re_restr`) and
  `scripts/build-dictionary.ts` drops the field, so the picker offers ひるこ
  for 恵比寿 though it belongs to 蛭子. Harmless in a list the user chooses
  from; fixing it means rebuilding the dictionary.
- A pin matches its run **everywhere in that book**. 杏子 the character and 杏子
  the apricot in one novel cannot differ. The same unbuilt positional work as
  the bookmark spans above.
- A re-imported copy of a book is a new id and starts with no pins.

**The gate is `yarn sweep:render`**, added for this. `yarn sweep:furigana`
resolves readings and cannot see a change to the code that turns them into
ruby, which is where the pin pass lives. Over the whole corpus, with every rule
on and names and counters off so that surfaces are rejected and cast their
shadows, the pin pass changes **0 of 100 chunks** when no reading is pinned.
`check:tap-consistency` unchanged at 98.0% / 128.

Three things the renderer alone cannot get right, each with a test that fails
without it: one pin makes the page carry furigana, so the line height and how
many characters fit on a page change with it; the slice cache key and the
re-render snapshot carry the pins, or a pinned page keeps serving the reading it
had; and a slice with a pin but nothing extractable still has to be painted.

### A bookmark is painted where it was confirmed, not wherever its characters appear

The matcher used to hand the painter a flat SET of surfaces, and the painter
painted every occurrence of each. So a word confirmed in one place lit up in
another: つい, confirmed as the adverb at the head of a sentence, was painted
again inside について further along the same line; きこんで, confirmed inside
敷きこんで because the dictionary has no 敷き込む, was painted inside 書きこんで
as well. That was fixture case 37, named and left unbuilt since
2026-10-01.

The matcher now emits positions. `confirmRuns` records where each confirmable
surface sits inside its run, `placeAccepted` keeps the ones the accept loop
admitted — longest first at a shared start, so 助手席 still beats 助手 — and
the painter paints those offsets and nothing else.

**Positions are keyed by the run's text, not by a character index into the
page.** The matcher scans an HTML string and the painter walks the DOM, and
the two will not reliably count to the same number — one sees `&amp;amp;`, the
other sees `&amp;`; one sees the chunk the reader prefetched, the other the
part of it that is laid out. They do agree on what the characters ARE.
`segmentRun` is a pure function of the run, so identical run text always
segments identically and a lookup by text is exact wherever it succeeds.

Two consequences had to be handled rather than hoped away:

- **The tap's text window cannot be used to find a placement.** It is fifteen
  characters back and twenty forward, so the run it contains is clipped at both
  ends, and until JTN-244 it was fused with that of the next paragraph too. The
  webview now reports the tapped run and the tap's offset within it
  (`tappedRun`), and `bookmarksInsideSpan` takes run coordinates.
- **The matcher's copy of the page has to be cut where the DOM is cut.** The
  reader appended prefetched HTML to its copy while `replaceOffscreenContent`
  deleted the DOM from the last laid-out character, so the paragraph at the
  seam was a truncated prefix in the page and whole in the matcher — and an
  exact lookup silently drops every highlight in it. `truncateHtmlAtVisibleChars`
  makes the two the same string. Guessing instead — falling back to a
  placement whose run merely STARTS with the one on the page — was written and
  thrown away: a truncated 助手 prefix-matches an unrelated 助手を呼ぶ and
  paints a span the matcher never placed, which is the bug this whole change
  exists to remove.

Measured over `test/corpus/bocchan.txt` against the proxy list
(`yarn proxy:bookmarks` — the reader's own list is on the device):
**11,074 → 7,078 painted characters, 29.7% → 19.0%**, 5,655 → 3,592 boxes. The
accepted surface set is unchanged at 1,267; only where they are painted moved.
Every one of the 328 "added" boxes is the surviving half of a box that lost its
neighbour, and exactly **three characters** are newly painted, all three
extensions of a span that was being cut short: 正直 → 正直に twice, and
一つつい → 一つついて.

`check:tap-consistency` unchanged at 98.0% / 128. `sweep:furigana` and
`sweep:render` byte-identical.

**One trade, named and accepted.** 年 in 八つという年の差 is no longer painted,
because the page's segmentation reads 年の差 as the word. The 年 inside
十数年にわたる still is, because 十数年 is not in the dictionary and 十数 + 年
is how that run segments. The rule — the characters have to be a word HERE —
is the one that was already decided; positions are what finally enforce it.

### A word that no mark reached

2026-12-31, JTN-295. A saved 天気 had no mark in 天気がいい, 事故 none in その事故 and 寝る none in 寝なければならない. The split takes the pieces with the largest sum of squared lengths, so a long
piece wins that cuts the word beside it: 天|気がいい, その事|故, 寝|なければならない. Counted first: every word with kanji that a tap finds in 6,000 lines of Tatoeba and the books, 31,580, was saved
alone, and its mark looked for. 2.7% and 3.1% had none with furigana off, 2.9% and 4.0% with it on. Many of these are no loss, a longer word that is marked, a phrase that a tap takes together, or
御 and 大 in a name. Where the index of Tatoeba has the word and nothing longer is marked, it was 1.4% and 1.6%.

Three conditions in `segmentRun`, and no second way to divide:

- **A phrase may not begin inside a common compound**: 気がいい inside 天気, 話をする inside 電話, 女のこ inside 彼女. A verb or adjective with its own endings may, 食べた in 朝食べた and 行って in
  先行って, or 朝食 and 先行 would win there, but not 人らしい in 旅人らしい.
- **Kana may not begin inside a form** of a verb or adjective: なければならない inside 寝なければ, たまえ inside 来た, いもの inside 怖い, and not behind the
  stem, 帰ら|なければならない, or the last kanji of a run, 毎日寝なければ. 話して in 電話して is no such form, as 電話 is a common word. This mends 敷きこんで too, where 着込む was marked.
- **Nothing in kana, or with 御, may end inside a common compound**: その事 inside 事故, お手 inside 手紙, 御用 inside 用件. A count may, ３年 in ３年後, but not ２時 in ２時間.

What is left beside the word is divided anew, and there がな, はな and のこ looked like words, 時間|がな|いの|だ. They are none before ない and こと.

| 3,000 lines, 15,569 words with kanji                                  |  before |   after |
| --------------------------------------------------------------------- | ------: | ------: |
| no mark for the word, furigana off                                    |     448 |     317 |
| no mark for the word, furigana on                                     |     550 |     418 |
| of the 3,846 that the index has, no mark and nothing longer, off / on | 50 / 61 | 21 / 32 |

134 words won their mark and two lost it, 上がり目 in 上がり目だった and 否み in 否みようもなく. **Every place that a saved word could mark** was compared on those lines too: 39,015 before and 39,079 after, 460 new and 396
gone. All new ones that the index does not have were read. They are the words that had been cut and what stands beside them. 自分のこと and 本がない were cut as のこ and がな before as well. One was wrong, 安い本は|ないで|すか, and is
mended with 脛 in 熱はないで|すね. The furigana do not change, `yarn sweep:render` has 0 of 100 chunks changed.

A page of 3,000 letters takes 2% to 6% longer to divide and mark, 288 ms and 304 with furigana on, and a paragraph of 9,000 letters no longer than before.

**With furigana on**, JTN-292: 君 in 小林君たち, 時 in 会議時には and 中 in 戦争中には had no mark, as the piece is 君たち, きみたち, and the page says くん. Where the page shows a reading that the piece
has not, and the first kanji can be a suffix there, it is taken apart. That is 24 places in 82,000 lines, and nothing is lost.

**Accepted:** a phrase that is saved itself, なければならない, ねばならない, ずにはいられない or てもいい, has no mark any more where it takes the ending of the verb, 帰ら|なければならない, though a tap on な there still
answers it. The verb has the mark, 帰らなければ, which has none otherwise. 分かった in kana has none in 本当のことがわかったんだ, as in 理由がわかったんだ before.

**Left:** compounds that the dictionary does not have so, 起き上って and 御家老, counts in kanji, 十年|間, and words that a word in kana cuts, はご|飯 in しまいにはご飯.

### A saved word is not marked where it is cut out of others

2026-12-31, JTN-303. The split of a page took 蟇 がま out of 全てがまた, 二位 にい out of 家にいた and 茹だる うだった out of 泣き出しそうだった, and a saved one was marked there. A tap no longer answers these since
JTN-288 ("An answer that is cut out of the words of the page is refused"). Counted first, in 6,000 lines of Tatoeba and the books: of 16,272 places that a saved word in kana of two letters or more
could mark, the table refuses 784. At about 575 of them the tap answers something else.

`segmentRun` now asks the same function, `isCut`. **It does not only drop the mark**: a refused word counts a trifle less than its letters, so the words beside it win, 全て|が|また and 家|に|いた, and get theirs. One rule more
than the tap has: a counted word that is a part of a longer form in the table stays, ならない in なければならない and できない in ことはできない, but not うだった in
そうだった.

On 3,000 lines 707 marks are new and 621 gone, of 39,078. The index of Tatoeba has 165 of the new ones, and none of those that are gone. The new marks of two letters or more that the index does not have were read, some 300, and about 8 are wrong, です|まして in 井筒屋ですまして and 行|っち|ゃ. Of 396 refused places the tap still has the same answer in 10, かかって|いる for かかっている.

It is 3% of the time that a page takes, 36 ms of 1,181 in a profile of nine thousand letters.

**Left:** 絶つ and 立つ in 時間がたつのは have no mark, as がた is a word too, though 角 つの has none any more. はたば in 彼はたばこの, where たばこ was not counted, and があ in はこがある. さる 猿 in おおきなさるがいる is lost to なさる, in a text
without kanji, where a tap has なさる too.

### Saving a word shows it before it is written

Bookmarking in the reader got slow when highlighting learned to read the
page: every toggle re-ran the whole matcher, and the matcher is ~130ms per
4,000 characters on a laptop with a synchronous dictionary. Measured where it
goes: deinflecting every substring of the page is ~51ms and the four batched
SQL passes ~47ms, and **none of it depends on what is bookmarked**.

So the pass is split. `analyseHtmlForBookmarks` reads the page — what each
stretch of characters could be, which entries those words belong to, and
where the page says a word — and `matchAnalysedBookmarks` is the synchronous
remainder that asks which of them are saved. The reader holds the analysis
against the HTML it was taken from, so a toggle repaints without re-reading.
A test counts the queries: zero after the first pass.

**Text that arrives is read alone** (JTN-328). A page grows by a piece every few turns, and each time all of it was
read again. `analysePage` keeps what was read by stretch of text and asks the dictionary only about the others. It does
not go piece by piece, though four samples gave the same marks that way: equal stretches are judged together over the
page, by the readings shown over them, by what stands in front of them, and a greeting by what is behind it. So each is
kept with those three (`settingOf`), and read again where one of them has changed. A word across the seam of two pieces
needs no rule, as its stretch is a new one once both are there.

Over all of 吾輩は猫である, as a download and as a text file, 112 pages were compared with a fresh reading: 5,592 marks,
all at the same places and for the same entries. Only the list of reasons names an entry fewer times in 13 of them.

That left the part the user was actually looking at. The button could not
change until the write had landed — a MAX(position), two INSERTs, and on the
way out two UPDATEs and a SELECT — so the stores now move first and an undo
puts them back if the write throws. The same for the list popover's tick,
which is the control that actually un-bookmarks.

Two things that forced themselves out of hiding:

- **The store had to learn which lists hold a key.** `remove` used to drop a
  key outright and a separate COUNT decided whether it should; now
  `listIdsByKey` is maintained on every add and remove, and a key stops being
  bookmarked when the last list lets it go. That also closed a quieter bug:
  the old COUNT spanned default and soft-deleted lists, which `load()`
  excludes, so an entry in a default list stayed "bookmarked" until the next
  hydrate silently flipped it off.
- **Reconciling against the database is only safe when nothing else is in
  flight.** Tap-remove from one list and tap-add to another, and the first
  write's reconcile reads the database before the second's insert lands and
  deletes a membership the user just asked for. A per-key in-flight count
  skips it; the test watches every store transition and fails if the word
  blinks off.

The ~8,500-id version string the reader rebuilt on every toggle — sorted and
joined, about 60KB — is now a 32-bit mix summed over the ids with the count in
front, one walk and no array.

### A word spelled exactly as the page spells it keeps the page

後味が悪い is the set phrase and ごみ is a JMnedict surname nobody has been
observed to use, and the reader printed ごみ over it. Queue `0cfac0-16`, which
is `0cfac0-10` met a second time.

The name wins on its type alone — `surname` is worth 18 — and the only thing
standing against it is the discount a word earns for being spelled exactly the
way the page spells it. That was 16, which left 後味 at exactly 93 against a
threshold of 90 — and the threshold is inclusive, so 17, 18 and 19 all still
print ごみ. It is now **20**, which lands 後味 at 89, and 20 only when the
counts have NOT settled on the name.

**The condition is what keeps this a tie-break.** 109 is the most this branch
can score — both candidates' matched text is the surface, so the length terms
never fire — so a flat 20 would mean no name could ever again beat a
non-common exact word in the furigana path, and the dominance floor above would
have nothing left to decide. A flat 20 was measured and rejected for that
reason, and because it cost 丸木: a real surname in the corpus
(丸木が芝の写真師で) that lost a `[name]` tag it should have kept.

Measured over all **67,299** corpus surfaces, **33 change**, none gained or
lost a reading, and every one was read:

- **19 only lose a `[name]` tag they should never have carried**, the reading
  unchanged: 万両 まんりょう, 別段 べつだん, 団子 だんご, 小間物 こまもの,
  敷石 しきいし, 旗本 はたもと, 木鉢 きばち, 毛頭 もうとう, 沙汰 さた,
  沙門 しゃもん, 沢庵 たくあん, 潮水 しおみず, 談義 だんぎ, 道楽 どうらく,
  釣竿 つりざお, 錠前 じょうまえ, 随行 ずいこう, 頭巾 ずきん, 鬼瓦 おにがわら.
- **10 change the printed reading to the word**: 人声 じんせい → ひとごえ,
  仰山 おおやま → ぎょうさん (無暗に仰山な音), 依怙 えご → えこ (依怙贔負),
  出立 でだち → しゅったつ, 田楽 たらが → でんがく, 船中 ふななか →
  せんちゅう, 船端 ふなば → ふなばた, 西日 にしにち → にしび, 遠国 とおくに →
  えんごく, 金満 かねみつ → きんまん (金満家).
- **3 are substring artefacts**, where the sweep's surface is not a word on the
  page at all: 本立 (the corpus says 栗の木が一本立っている), 階下
  (二階下に居た) and 間物 (inside 小間物). Neither reading is right because
  neither spelling is there.
- **One regression, named and accepted**: 肋骨 ろっこつ → あばらぼね. ろっこつ
  is the reading in practice and it was reaching it through JMnedict. The word
  entry lists あばらぼね first and the build keeps JMdict's order, so taking the
  word hands back the rarer of its two readings. The cause is the kana order,
  not this discount.

杏子 is unmoved at きょうこ — the frequency work's own case, and safe because
あんず is common, which takes the deeper `exactCommonWord` branch instead.

**The tap shares this scorer**, and `check:tap-consistency` cannot see a chip
appearing or disappearing — it counts whether two taps agree on a span. So the
354 surfaces the corpus reads as names were resolved through
`autoLookupWithOffset` before and after: **none of them changed**, in content
or order. Not a proof that no tap can move, but none does here.
`check:tap-consistency` itself is unmoved at 98.0% / 128, and `sweep:render`
moves 30 of 100 chunks, which is the 33 readings reaching the page.

### A saved word is marked where its spelling means it

2026-12-29, JTN-227. A saved あれ marked every 彼, あたし every 私, もと 本 and 行う 行った: 15% of the marks for the
words of N5 to N3 stood on another word. The tap, the drag and the furigana already asked which word a
spelling usually is. The marks did not, which this document noted with 彼の. That was only how it was, and
nothing had been measured. Now they ask the same functions, `wordOfLoneKanji`, `usageOf`,
`usageOfForm` and `withoutWordAndParticle`, through `entriesMeantBy` in `usage.ts`:

1. **A reading that the page shows over the word decides**, from the furigana, a pin or the book. A saved うち is
   marked at 家 with うち over it, and not with いえ. It has to be over all kanji of the word. A reading that no entry
   lists is compared in the kana of old books, いんだう over 引導 and こゝろ over 心, and いい is よい (`old-kana.ts`). Dots over a
   word, 言葉《・・》, are no reading. A page is marked by the text of a run, so where one text stands twice, with two
   readings, a word has to fit both, and a reading that is there only the first time counts for all.
2. **Without one, a word goes where the usual one is clearly likelier**:
   - it is no common spelling of it, and it is one of another word: 彼 あれ, 悪い 憎い, 何時 いつ;
   - the kanji stands alone and is usually another word: 本 もと, 中 ちゅう. No suffix and no counter stands alone,
     so 的 is まと and 歳 とし there, as on a tap. Alone is with no kanji or number beside it and
     no katakana in front, so ちゅう stays in 休暇中 and ダイエット中, and ねん in 3年.
     A counter is out even where it is as easy as the noun: a saved にん marked 110 places in 376 sentences with 人 and
     marks 14 now. Of 3,260 kanji only 人 にん, 位 い and 羽 わ are concerned (JTN-180). A space parts the number from its
     counter, so 12 人 loses its にん too;
   - another verb with this spelling or form is more common or easier: 入る いる, 行った 行う.
3. **Where nothing clearly tells them apart both stay**: two words that own a kanji on one level, かた and ほう, いえ and うち;
   two verbs that differ only in the number of senses, ひらく and あく; two nouns of one compound, しじょう and いちば.

彼の is no word in the split of the text either, so a saved 彼 is marked in it. And 々 is part of a word, 人々: it ended one
before, so 人々, 時々 and 我々 were never marked, and 人, 時 and 我 in them were. The matcher and the page have one
check for this now, `isJapaneseTextAt` in the core package.

What the evidence is worth was measured first: in 40,000 sentences of Tatoeba, how often a word of N5 to N1 is meant
after all where it stands against it.

| evidence against the saved word                       | right | wrong |      |
| ----------------------------------------------------- | ----: | ----: | ---: |
| a word and a particle                                 |     1 | 1,343 | 0.1% |
| lone kanji: no common spelling                        |    37 | 8,539 | 0.4% |
| lone kanji: a common spelling, but not the usual word |    49 | 7,582 | 0.6% |
| another verb of this form, by spelling                |     1 |   358 | 0.3% |
| another verb of this form, by level                   |    11 |   433 | 2.5% |
| another verb of this spelling, by level               |    29 |   492 | 5.6% |
| compound or verb: no common spelling                  |    62 |   815 | 7.1% |
| **kept:** noun of a compound, by level                |    16 |   117 |  12% |
| **kept:** lone kanji, both own it on one level        |   177 | 1,005 |  15% |
| **kept:** another verb, only by the number of senses  |    84 |   285 |  23% |
| **kept:** lone kanji beside a kanji or a number       |   270 |   267 |  50% |

Wrong marks and missed places by the index of Tatoeba, 40,000 sentences, and 6,000 of them with furigana:

| saved                        | marks           | wrong        | missed        | with furigana: wrong | missed        |
| ---------------------------- | --------------- | ------------ | ------------- | -------------------- | ------------- |
| N5                           | 76,804 → 68,265 | 14.9% → 3.9% | 27.4% → 27.1% | 15.1% → 3.9%         | 28.0% → 28.0% |
| N4                           | 48,801 → 42,701 | 18.5% → 4.0% | 15.8% → 12.9% | 18.6% → 3.8%         | 15.7% → 13.4% |
| N3                           | 37,733 → 36,208 | 11.0% → 6.5% | 11.6% → 10.4% | 10.9% → 5.5%         | 11.6% → 11.1% |
| 200 words of 1,000 sentences | 17,063 → 16,476 | 7.9% → 3.6%  | 20.4% → 19.5% | 4.7% → 2.5%          | 18.9% → 19.2% |

Without furigana 2,050 places of N5 to N3 are newly marked and 115 lost, with it 290 and 115: there the page
itself shows the other word, はなし over 話している (mended since, see "The furigana of a form
is of a word that has it") and とし over 年. Of 100 changed marks read by eye, half of them in Bocchan and
none of them 彼 or 私, 90 are better, 8 worse and 2 neither.

A slice takes about 10% longer, 265 ms for 3,000 characters in Node where it took 240, with 132 queries for 129.
Saving or removing a word still asks nothing.

**What a rarer word keeps**, saved alone, in 6,000 sentences:

| saved         | marks before | after | with furigana |
| ------------- | -----------: | ----: | ------------: |
| 家 うち       |           65 |    65 |             1 |
| 方 ほう       |           21 |    23 |             0 |
| 開く あく     |           25 |    22 |            13 |
| 止める やめる |           10 |    10 |             8 |
| 市場 いちば   |            2 |     2 |             0 |
| 中 ちゅう     |           58 |    21 |             7 |
| 内 うち       |          126 |     3 |             3 |
| 元 もと       |           84 |     7 |             7 |
| 行う          |           55 |     9 |             9 |
| あれ          |        1,064 |     6 |             6 |

**Accepted, by name:**

- **抱く いだく**, 22 places: Tatoeba reads it so for a hope or a grudge, and the furigana has だく.
- **体 からだ written 身体**, 12, and 画 え. The furigana has しんたい and かく.
- **行う in 行った**, 9 of 230, and **決める in Soseki's 極める**, which is きわめる.
- **空 から**, 6, **球 たま**, 6, **側 がわ** behind kana, 5, **辛い つらい**, 3.
- **この behind 誰が**, 8: 誰が is no word any more, and the split takes がこ.
- **A reading in the book that the dictionary does not list for the word**: 誰 たれ, 妹 いもと, 淋しい さむしい and 可愛い かあいい, and
  a kanji whose ruby stops before old okurigana, 昔《むか》し and 私《わたく》し, 54 times in 吾輩は猫である. Nearly all other
  readings that refuse every word are glosses, 宅《うち》 and 室《へや》, where the saved word is not what the page says.

**Not in this change.** Words that only sound alike in kana, きた 北 and あった 合う, are 2% of the marks. The same evidence is weaker
there: it would take 取る from とって, 優しい from やさしく and 誰 from だれ. A drag's walk in place of `segmentRun` was measured
too: it marks more pieces cut out of a word, 315 for 124 in N5.

### A saved word is marked inside a phrase

2026-12-29, JTN-227. Half of the places where a saved word stood without its mark were inside a longer entry of the dictionary: それ in
それは, 雨 in 雨が降る. The user saved the word and it stands there, so it is marked. The split of the text is as it was. A
phrase is only taken apart once more, without itself, and only in one shape: **a word and a particle, and at most one more word**.
Where the phrase is saved too, its mark covers those of its words.

It is no phrase, by the tags of the dictionary:

- **an entry in kana alone that is not tagged as an expression, or is an adverb or a conjunction**: もっとも is not もっと and も, すると not
  する and と, and いもの 鋳物 has no 芋. One that begins with a pronoun is taken apart all the same, unless も follows: それを is listed as a
  conjunction and ここに as an adverb, and 230 of 230 such marks were right by the index of Tatoeba. いつも has no いつ;
- **two nouns with a particle, unless the entry is an expression**: 女の子 has 子, and 茶の間 no 茶 and 日の入り no 入る.

Nor is one that is cut out of a longer word: 人の子 in 人の子供 has no 子, and 話をする behind 電 no 話, since 電話 is a word.

**The phrase says how its words are read** where the page does not: 間に合う is まにあう, so a saved あいだ has no mark in it, and 気に入る has none
of はいる. Except for a greeting, since 今日は is listed as こんにちは only and mostly is きょうは.

Every entry taken apart without the shape gave 28% more marks for N5, and most of them were pieces, 下 of 下さい and ま of また.

| 12,000 sentences | marks before |  after |
| ---------------- | -----------: | -----: |
| N5               |       20,390 | 22,017 |
| N4               |       12,996 | 13,391 |
| N3               |       10,854 | 11,304 |

Of the new marks 956 are right by the index and 53 are not. For 1,452 it has only the phrase as one word. Of 100 read by eye 93 are right,
5 wrong and 2 doubtful. A page of Bocchan gets about 3 more marks for N5 and N4, and 1 for N3. A slice takes no more queries, and no
difference in time could be measured.

**Accepted, by name:** も in 最も, and より in よりも for a saved よる, which is marked so outside a phrase too. 本当に and 自由に have the mark of
本当 and 自由, since they are written with kanji, though the index takes them for one word. すぐに in kana has none of すぐ. 前 has none in
朝食前に, since 食前 is a word, and 話 none in 電話をする, where 電話 has none either: the split is 電 and 話をする. 子 has none in 女の子達, though it has in 女の子たち: 子達 is a word of the
dictionary as 子供 is, so nothing tells the two apart.

**A word in kana is marked for another that sounds alike**, as it is outside a phrase: ついた in 嘘をついた for a saved 着く, ひいた in
風邪をひいた for 弾く and とった in 年をとった for 撮る. The phrase says how its words are read, and not which they are. It is about 2% of the new marks in
Tatoeba and 0.8% in the books. So are でない in でないと for 出る and おき in 2日おきに for 沖.

### A word reads the same on every page

2027-01-01. The reader asks for the furigana of all words of a page at once, without those it has from the pages before. In three places what it got
for a word depended on the others in that question, so a word could change from page to page, and with the pages that were read before:

- **The order of names.** Names are asked for 500 at a time, by kanji and by kana, and the first of equal readings is taken. With より in an earlier
  part than 寄 the surname より came first, otherwise たかより. The same decided whether 手 or 早 is a surname, and so what stands over the word behind it.
  Names now have the order of the dictionary, and 依 is やすし and 寄 たかより on every page.
- **The level of a word.** A word of no JLPT level has the level of its part, 共に in と共に and 嫌 in 嫌に, which settings that show furigana for some
  levels only go by. That part was looked up in what was asked for with the word. It always stands on the same page, but the reader does not ask again
  for what it has from an earlier page, and then the word had no level.
- **A noun before する.** 脱出す is known for 脱出する without its る only if 脱出 was asked for.

Each word of half of Bocchan, of 300 paragraphs of Chinese novels in translation, of 240 of other books and texts, and of 1,500 sentences of Tatoeba
was read by itself and with its page, with names or counters or both on, 1,430,087 times. **3,137 answers were different: 794 words had another level,
25 were a surname or not, 10 had another reading, and one was a noun before する or not.** In 989,778 answers of the new code for such a sample none is.

With names and counters on, 13 of 5,219 lines read differently when the same lines were put on other pages, now none. **The readings that one of
two pages had before, and no page has now:** 寄 より (たかより), 廷 てい (ただす), 施 し and す (えい), 鄒 そう (しゅう), 妖 よう (あや), 溜 ため (たまり), 慕 もと (しのぶ),
欣 こん (きん), and 祝部 ほう (いわい), the one in brackets being the one that is left. Against the pages in their order that is 9 lines. **Several are
worse, 廷 in 宋朝廷の and 寄 in 寄らば, and accepted here** (朝廷の is ちょうてい on every page; of 宋朝廷の the page takes 宋朝, and 廷 is left over): nobody was counted with these names, most pages had the reading in brackets already, and the
first in the dictionary is no better a guess than chance was. Which reading of such a name is the likely one is a question of its own.

Of two names with the same kanji and kana the second is no longer dropped. Among the 15 such pairs that changes 杜甫 only, now a given name and no
surname, still とほ.

`sweep:furigana` and `sweep:render` change nowhere: both always ask in one order, so they can't see this kind of fault. Taps don't go this way and are
the same. A page of 900 characters takes as long as before in the median of 20, 139.8 and 129.0 ms, and 195.6 and 200.4 ms in the Chinese
novels, all 20 together 1 % and 5 % longer. A page opened first asks as many queries for as many words as before. One that is read after others
sends the word dictionary 2 to 9 % more values, the parts above and the entries found for them, mostly in as many queries: 8 of 35 such pages had 1 to 5 more.

### A book's text is escaped where it becomes HTML, and nowhere else

2026-12-28, JTN-38. The model counts a book's characters in its text and the
page counts them in its DOM, and the next slice is only asked for when the two
agree on where the last one ends. Text went into the page as it was, so `&amp;`
counted five in the model and one on the page, `<b>` three and none, and the
reader could not go past the loaded pages. A bare `<` also hid every word up to
the next `>` from the furigana code.

`plainTextToHtml` and `parseAozoraToHtml` now escape each line before adding any
markup of their own. The model goes on counting the text. The furigana code
decodes an entity where it reads one, so `衣&食` is offered and matched as three
characters, and escapes what it writes back.

Escaping alone would have been a regression. An Aozora download is XHTML, and
one without `<ruby>` takes the same path: **44 of 200** downloads sampled at
random, every one of which would have shown its `<br />` tags. They
already counted short for the same reason, all 44, and the 28 longer than the
three pages a book opens with stalled. They are now read as text
(`aozoraXhtmlToText`), decided by where the book came from and not by what it
looks like, since a tag in an imported file is something the file says.

The same rule decides which books are shown whole, with ruby of their own: only
an Aozora download, whatever `<ruby>` a file or an article spells out. That
markup keeps only the tags and attributes that lay out text (`keepBookMarkup`).
Over 156 such downloads the page's text and its layout are unchanged.

`\r\n` stalled the reader the same way, with no markup in sight: slicing took a
line break for one character. `parseBookContent` now makes it one.

Measured by cutting real books into slices and comparing the page's count with
the model's. Books with a slice that comes up short, which stalls any book longer than one:

|                                                | before   | after                  |
| ---------------------------------------------- | -------- | ---------------------- |
| Aozora downloads without ruby                  | 44 of 44 | 2 of 44                |
| Aozora text files with ruby notation (`\r\n`)  | 3 of 3   | 0 of 3                 |
| Shared articles (Japanese Wikipedia and Qiita) | 2 of 5   | 0 of 5                 |
| Starter book and `bocchan.txt`                 | 0 of 2   | 0 of 2, HTML identical |

`yarn sweep:render`: 0 of 100 chunks changed. `yarn sweep:furigana`: 0 of
67,299 surfaces changed.

Accepted:

- An Aozora download without ruby loses its formatting: indents, heading size,
  blank lines, and the bold or italic that stood in for emphasis dots (9 of the 44).
  A gaiji, which was a picture that could not load, is `※`. JTN-143 shows its character.
- A place saved in one of those downloads is kept in the first ten pages. Further
  on it counted the tags before the loaded slice, and those are taken out by
  proportion when the book opens. That is close where the tags are spread evenly
  and was up to five pages out in the worst sampled book.
- A text file or an article with `<ruby>` tags in it shows the tags, where it
  used to show the ruby. Nothing the app offers produces one: the file picker
  asks for plain text, and articles and Syosetu chapters arrive as text. Its
  saved place is converted to the same character. The tags after it are now text
  still to come, so one that was finished can become unfinished when it is opened.
- A place saved in a file with `\r\n` can land a little further on, once: one
  character for each line before the loaded slice, which starts ten pages back.

The 2 of 44 were slices that ended inside the indent of a line. That is the next
entry.

### A slice is cut where the page and the model agree, not at the exact character

2026-12-28, JTN-44. A slice used to be cut at whatever character its budget ran
out on. Three of those cuts are counted differently by the page and the model:

- **Inside an indent, or the blank end of a line.** What is left of the line is
  blank, and a blank line is not rendered, so the page came up short and nothing
  more was loaded.
- **Between a word and its reading.** The next slice began with `《すわ》`, which
  the page showed as text, and as many characters of the book were skipped at
  the end of that slice.
- **Inside a `｜` group.** The cut moved out of the group, but the place it was
  reported at did not.

`sliceContent` now takes in the whole of what such a cut would break, the line or
the group, and says where the slice really starts and ends. The hook uses those
places. A start only moves back and an end only moves on. Moving an end back was
tried: in a paragraph of several pages it could end the slice before the place
being opened, and the reader then lost that place. Nothing about how a character
is counted has changed, so a saved place means what it did.

A slice can now end with a word and its reading, so the page no longer deletes
that reading when the next slice arrives (`replaceOffscreenContent`).

Every character of a book tried as the end of a slice of 300 (the first 20,000
characters of a longer one), and every book read through at 16 slice sizes:

|                                            | cuts short | cuts long       | reads that stalled |
| ------------------------------------------ | ---------- | --------------- | ------------------ |
| Starter book, 15,995 cuts                  | 120 → 0    | 1,291 → 602     | 1 → 0 of 16        |
| 11 Aozora text files with notation, 94,522 | 517 → 0    | 11,055 → 10,305 | 9 → 0 of 176       |
| 4 without notation, 7,784                  | 70 → 0     | 0               | 0 of 64            |
| 11 Aozora downloads without ruby, 18,207   | 116 → 0    | 0               | 1 → 0 of 176       |
| Made-up text indented with spaces, 14,684  | 1,335 → 0  | 0               | 10 → 0 of 16       |

What is left in "long" is notation the page itself shows differently, below. With
its two readings of that kind taken out, the starter book has no long cut either,
and reads as the same text at every slice size.

A saved place was opened at every second or third character of those text files.
98.8% open on the same character as before. The rest used to open up to 11
characters out, because the slice they opened in began at a bad cut, and now
open nearer: exactly at their place unless notation below comes in between.

Not fixed there: notation the page itself showed differently from how it is
counted. Most of it is the next entry. What is left:

- A line with text and `［＃改ページ］` showed only the page break, and the model
  counted its text, so the page came up short there. None of the sampled books
  uses that note. Fixed since, with JTN-141.

### A slice takes in whole paragraphs, or whole sentences of a very long one

2026-12-28, JTN-134. The page gives every slice paragraphs of its own, so a cut
inside a paragraph showed it as two: the line stopped early and the text went on
as if in a new paragraph. The starter book had 庄太 | 郎は元来 in it. Furigana and
the marks of saved words are looked up in each half alone, so a cut word also got
a wrong reading: 冷 | たい was read ひや, 自 | 分 じ.

`sliceContent` now takes in a paragraph of up to 1,000 characters whole. A longer
one, as in a book stored as a single line, is cut after a sentence, and after the
sentence's own reading or note. 「行くよ。」と云った。 is one sentence, and talk without
anything between ends at 」「. A sentence of more than 1,000 characters is cut where the
budget ends, as before. The rule for the edges is the same as above: a
start only moves back, an end only moves on. Slices are cut when they are loaded
and never stored, so a book already on a device gains from this as well, and no
saved place, mark or pin has moved.

Each book read through from its start, at 15 combinations of screen, font size
and furigana. Readings are compared with those of the book rendered in one piece,
at 6 slice sizes for the starter book and 2 for 坊っちゃん:

|                                          | Starter book       | 坊っちゃん, one line of 40,000 |
| ---------------------------------------- | ------------------ | ------------------------------ |
| Cuts inside a paragraph, phone           | 29 of 30 → 0 of 27 | 77 of 77 → 74 of 74            |
| of them inside a word                    | 13 → 0             | 24 → 0                         |
| Readings that differ from the whole book | 20 → 0             | 17 → 0                         |

A tap reads across a cut once both slices are on the page, and is not changed by
this. While only the first is, it sees the text end there: of the taps on the last
12 characters of a phone's slices, 28 of 321 (starter book) and 53 of 863 (坊っちゃん) were
answered differently for it, どうし for どうしても. Now none are.

Accepted:

- A paragraph of more than 1,000 characters still shows a false new line at each
  cut. Joining the halves is work for the page, not for the cut.
- A slice is up to about 1,000 characters longer at either end. Rendering takes
  about 110 ms more for each 1,000 characters, and 135 ms for a slice of 516.
- Cutting a very long line reads its sentences from the start. In Hermes on a
  computer, near the end of a line of 300,000 characters, that takes 150 ms where it
  took 10. Copy nothing in that loop: Hermes copies what `slice` returns, V8 does not,
  and one such copy per sentence took 5 s there and could not be seen under Node.

### A reading or a note belongs to the word before it

2026-12-28, JTN-45. The model skips every `《…》` and `［＃…］`. The page showed some
of them as text, and skipped as many characters of the book at the end of the
slice they were in. Of 60 Aozora text files chosen at random, 50 have notation. In
those, 646,787 characters:

- **Emphasis**, `つうや［＃「つうや」に傍点］`: 259, and the word was shown twice. The
  dots now go on the word before the note. In every one, that is the word it quotes.
- **`々`**, `人々《ひとびと》`, and `〆` and `ヶ`: 85. They were not among the kanji a
  reading looks for, nor were the rare ones outside the basic plane. `〇` is left
  out: none has a reading, and other text may use it as a bullet, `〇《火球》`.
- **A described character**, `※［＃…］《みは》`: 28. `※` with its note now counts as a
  kanji.

The entry above first called the second of these "a reading after kana". There was
no such reading in the 50.

|                                         | starter book | 50 text files |
| --------------------------------------- | ------------ | ------------- |
| lines the page and the model differ on  | 2 → 0        | 299 → 2       |
| characters skipped, read from the start | 9 → 0        | 1,251 → 10    |
| cuts that do not match                  | 151 → 0      | 18,559 → 155  |
| of                                      | 3,999        | 140,444       |

Against the ruby in Aozora's own XHTML of the same works, 41 of 44 books are now
the same, from 21. Two have a reading on a Latin letter, below. The other has two
editor's marks, `ママ`, that are not readings. Three places in the starter book look
different: its two described characters have their readings over them, and
`※枕《かじまくら》` has it over both characters. `yarn sweep:render` changed 0 of 100
chunks, as it must: it renders text without this notation and does not call the
parser.

The model counts as it did, so a saved place still means the same character. A
place saved further on in the same slice as one of these had counted what the
page showed. Reading each book from the start and saving at up to 1,500 places,
of which 1% could not be judged:

- 40% used to open off the text they were saved on, by up to 57 characters. Now
  14% do, by up to 25.
- 7% open further off than they did, by up to 20 characters, most of them places
  that used to open exactly. A place saved from now on opens exactly, unless its
  slice has one of the two lines that still differ before it.

Accepted:

- With all furigana off, the reading of a described character is hidden like any
  other, and `※` says nothing by itself. The reading used to show, as text. Since JTN-143
  the character itself is there, if its note names it.
- A cut inside an emphasised word leaves the word without its dots. So does ruby
  between the word and its note, which none of the 50 has.
- In imported text, brackets around a name straight after `々`, `〆` or `ヶ` are now
  ruby, `我々《ギルド》`, and hidden with furigana off. They already were after
  common kanji, and in the 50 books these are all readings.

`《…》` after kana, Latin letters, `〇` or punctuation stays text. By Aozora's rules it
is a reading after any of these but punctuation, and the 50 books have two, `Ｘ《エッキス》` and
`Ｕ《ユウ》`. In web novels and other imported text it is a name in brackets, `彼は《スキル》を使う`
or `新作VRMMO《アルカディア》`, and as ruby that would vanish with furigana off. The model did
not count it until the next entry, which cost far more than the 10 characters in those books.

### The page and the count go by one reading of a line

2026-12-28, JTN-141. The parser had its rules for notation and the model had others. Where
they differed, the page showed characters that were not counted, and the next slice then
skipped as many of the book: a chapter with names in brackets lost whole lines. `readLine()`
(`packages/japanese-reader-core/src/book-notation.ts`) now splits a line into text, words with
readings and notes. The page is made of those pieces and the model counts them, so a
difference has nowhere to come from. A test puts bits of notation, whole and broken, together
at random and compares both, for the whole text and for a slice of it.

That also settles what differed besides brackets: a line with `［＃改ページ］` keeps its text,
`[#改ページ]` is not counted, and a NUL is shown as `\ufffd`, since a page leaves it out.

**From a web page, only `｜` marks a reading.** Syosetu chapters and shared articles are stored
with `｜` before each word that had ruby. Any other `《》`, `［＃` or `|` there is something the
page says. In a file `固有技能《鑑定》` stays a reading, as Aozora's own files need it.

Chapters saved before readings were marked have them as the page's brackets, some in `()` and
some in `《》`, whichever the author typed. Nothing in the text tells those from a name. They
are shown as text, `陽務《ひづとめ》`, as those in `()` always were. Nothing is lost that way,
where a name taken for a reading is gone with furigana off. Older articles had the reading
right after its word without any mark, so nothing changes for them.

Read through by the shipping hook, a line being cut or gone if it is not on the page whole:

|                                              | before         | after |
| -------------------------------------------- | -------------- | ----- |
| Syosetu n3652gg, chapter 3, 2,200 characters | 39 lost        | 0     |
| the same, chapter 30, 956 characters         | 12 lost        | 0     |
| 400 made-up lines with a name in each        | 77 lines short | 0     |

`yarn sweep:render`: 0 of 100 chunks changed. `yarn check:tap-consistency`: 98.1% of 11,364,
the same output before and after. Neither calls the parser.

Reading a line by one regular expression costs more than two loops did: a book of 300,000
characters is parsed in about 100 ms under Node, where it took 20. A slice takes 1 ms, where
it took 15, since the model keeps where each line starts. A run of 20 kanji or more is taken
at once: without that, 40,000 in a row took 8 seconds.

**Saved places.** `placeNow()` (`former-places.ts`) converts a place that was saved with
another length, and took over what `barsNotCounted()` did for JTN-72. The page always counted
what it showed from the start of the slice it had loaded. So it finds where the slice began
that the old version opens for the place, and counts on from there as the page did. The place
is where the version before this one would open it: exactly, in twelve texts opened at 60
places each. Marks and pins are kept by word and not by place.

It takes a slice to begin with its paragraph, as since JTN-134. A place from before that can be
off by the names in part of a paragraph, 1 character with short paragraphs and 15 with long
ones that are full of names. The saved length tells those versions apart only in a book with
stray bars. After a line of only a name in brackets a place can be off by that line.

Sessions of up to 6 pages in the version before this, each opened somewhere in the text, and
how far from the character it was left on the book then opens, in characters:

|                                             | not converted | converted     |
| ------------------------------------------- | ------------- | ------------- |
| n3652gg, chapter 3                          | 73% exact, 10 | 73% exact, 10 |
| n6169dz, chapter 2, as saved before marking | 21% exact, 27 | 73% exact, 3  |
| 6,000 made-up characters as a chapter       | 31% exact, 56 | 39% exact, 33 |
| the same as a file of 37,000                | 5% exact, 707 | 18% exact, 50 |

A page is about 240 characters. What is left comes from the old version itself: it skipped
text after about three pages, and nothing it saved says where. Counting on from 2 pages back
and not 10 is nearer after sessions of up to 19 pages, 24 against 82 in the last text, but
further off after short ones, 54 against 50 there and 23 against 10 in the real chapter.

Accepted: a device that has not updated scales the part of a new place before its last ten
pages by length. It opens 9 to 30 characters off in the made-up texts, 0.7 and 1.7 in two
real ones. That adds up if a book goes to and fro without being read, to 144 after five
rounds in the worst, and ends when both devices have updated.

### Aozora's gaiji are characters, and its editors' notes are not printed

2026-12-28, JTN-143. A character that Shift_JIS lacks is a picture in Aozora's XHTML, and
`※` with a note in its text. The reader has no such pictures, so a book with ruby of its own
showed a broken image, and any other book `※`. A book with ruby also printed the notes,
`［＃改ページ］` or that a word is misprinted in the source, and other pictures as broken images.

Most notes name the character by its code, `U+25954` or `第3水準1-88-85`, and that character is
now on the page. The second is a place in JIS X 0213. `gaiji-table.ts` has its rows without
the kanji that Shift_JIS has, 4,935 characters in 21 KB. A code that is no character, or one
of ASCII, leaves `※`, so no note can put a tag into the page. Other notes are not shown, those
that quote `［第一章］` or a word with a note of its own included. In the XHTML, the note on a `※`
in a word with ruby comes after the whole word.

All that the page shows, in six books with ruby, one without and two text files:

|                                  | gaiji | now a character | notes printed |
| -------------------------------- | ----- | --------------- | ------------- |
| 1317, XHTML                      | 134   | 128             | 90 → 0        |
| 61619, XHTML                     | 64    | 63              | 80 → 0        |
| 3807, 45397, 48992, 55763, 50328 | 5     | 5               | 0             |
| 1317, text file                  | 129   | 129             | 0             |
| 61619, text file                 | 64    | 63              | tail of 1 → 0 |

The seven that stay `※` in the XHTML have no code: accented Latin letters, which its notes
only name, and a sign that Unicode lacks. In all nine the page and the model count alike.

**Saved places** go through `placeNow()` as well. In a book with ruby the page counted the
notes, and the stored length tells whether they were in it. Such a place is found in the
markup of then and counted again without them. Of up to 60 places in each book, all open on
the same text; one inside a note opens where the note was. In the text files all of 159
places do, counted as the page of then did, which took a kanji of two units for one `※`.

The hook saves a place only together with the length it was counted in, for such a book too.
It used to save the length that the page reports, by itself, and later a place without one.
With a row that an old version sent in between, that gave a place of one count and the length
of the other, which was then converted for nothing. The model counts these books as the page
does, with furigana on and off, so the page's report is not needed.

Accepted:

- A device that has not updated opens a new place in a book with ruby too early, by the notes
  before it: at most 715 of 43,530 characters in 61619 and 1,631 of 309,714 in 1317. It also
  saves its own length on opening, so the updated device converts that place again. That adds
  up each time the book goes to and fro, to 3,575 and about 8,000 after five rounds, and ends
  when both devices have updated. Books without notes are not affected.
- `※［＃「※」は底本では「…、U+775C」］` in a text file shows the character of the correction.
  None of the files has one. In the XHTML such a note is told apart.
- A character that the font of a device lacks shows as an empty box where `※` was.
- A note ends at the first `］`, but for that of a gaiji's note and of `［…］` in one `「」`
  without other marks. So `［＃「後略］」はママ］`, which quotes a `］` alone, leaves `」はママ］`
  on the page, as does one that quotes `［「あ」］`, or a note in a note in a note. None of the
  books has one. Patterns that took these out too were tried on made-up lines in which notes
  quote the text before them, and each also took text of the book, in 62 to 3,812 of 200,000.
  This one took none. Only a note that never closes its `「` could.
- `※` stays where a note names no code, though its description is dropped.

### A kanji of two code units is a kanji, and still counts as two

𠮟 and 𠮷 are outside the first plane, two UTF-16 units each, and 﨑 is in the
compatibility block. The page took none of them for Japanese (JTN-239), nor did
the furigana (JTN-240): a tap on 𠮟る did nothing, a saved one was never marked, and
𠮷野家 was read のえ over 野家. `japanese-text.ts` in the core package now has the
one test for a kanji that the tap, the marks, the furigana and the long press use.
A length and a place still count code units, so no saved place moves.

They are rare. 100 text files and 47 downloads of Aozora have 124, all from our
gaiji, 106 of them 𢌞. Tatoeba has one in 249,030 sentences.

With all furigana on, all 55,685 paragraphs of those books are read as before, and
so is Bocchan in `yarn sweep:furigana` and `yarn sweep:render`. Of Tatoeba one
sentence changes, where 𠮟りつける gets しか.

- **𢌞 has no reading, where the author gives none.** It is an old form of 廻, and
  the dictionary has neither it nor a word with it.
- **A reading chosen before for a part of such a run.** One for 山 stays over the 山 of
  山﨑, with さき beside it now. One for 野家 in 𠮷野家 gives way to よしのや, as it
  always has in 吉野家: the longer word starts first.
- **A long press takes the whole run**, 山﨑 or 𠮷田. Where 山 was told to have no reading,
  only a 山 elsewhere, or clearing all of them, takes that back; a reading chosen for
  山﨑 wins over it.
- **A run that the dictionary does not have offers nothing**, as for any other kanji.
  With furigana off, a press on the 田 of 𠮷田 offered the readings of 田 before. The
  147 books have 43 such places, 26 of them 𢌞轉.

Known, and left:

- 𠮟 written as `&#134047;` in a download with ruby of its own ends the run for the
  matcher and not for the page, so nothing in that run is marked. None of the 47
  downloads has such a code.
- In a book that an older version showed as markup, a place saved exactly between
  the halves of a pair would move by one. The page never reports such a place.
- The tests for a kanji in `lookup.ts`, `deinflect.ts`, `usage.ts`, `auto-name.ts` and
  `word-and-particle.ts` are not changed: a tap on 𠮟る, 𠮟られた, 𠮷野家, 山﨑 and 上﨟
  gives the right word on each character. `book-notation.ts` has its own on purpose,
  with 々, 〆 and ヶ, for how far back a 《reading》 goes.

### A word in old forms is read and marked as the same word in the forms of today

讀者 was read もの over 者, and a saved 読者 was not marked in it (JTN-242): the
dictionary lists some old spellings, 學校, and not most. A word that it does not
have as the page spells it is now asked for in new forms, and what the dictionary
says of 読者 then holds for 讀者, with every rule for choosing between words. The
table is `old-forms.ts` in the core package, which the search for books uses too.

In 100 Aozora books, read as if their authors gave no reading, 7,275 words more are
read whole, and nothing changes in a paragraph without an old form. Where an author
does give one, 134 that were wrong, missing or in part are right now, and 16 are
inside a longer word, 開闢 in 開闢以來. One that was right differs in voicing, 靜心
しずごころ where the author has しづこゝろ. It takes a few per cent more time. The search for books gives the same key for each of 463,488 names and characters.

- **Only a word of two kanji or more.** With the table over the whole text, 69 of the
  authors' readings that were right became wrong, 53 of them 眞 まこと, read as 真
  しん. 傳 went from でん to つて, and 與 from あたえ to むた.
- **The reading of a name over one kanji is left out beside a kanji that has none**,
  where either is an old form: うた over 樂 in 寫樂. For every lone reading there, as first planned, it
  would have taken 363, of which nearly half are right: ひゃく in 百兩, しょ in 諸靈.
- **A name for just the spelling of the page gives way to the word**, as in new forms.
  That is so in 413 places of those books. Read one by one, the word is better in about
  343 (眞理 was まり, 王國 おうくに, 出來 いずき, 澤山 さわやま), and neither is right in about 23.
- **What gets worse**, and is accepted: 兩國, a place in 44 of its 45 places, is りょうこく
  and not りょうごく, 大佛次郎 is not おさらぎ, and 豊國祭 not とよくに. Nothing the app asks
  today tells 両国 from 図書, whose name ずしょ is wrong: both are common words with
  another usual reading, and 兩國 was never seen as a name. A count can win over a name
  too: 九條家 is きゅうじょう and not くじょう.
- Where a longer word is found, a part of it that was marked before is not: 子 in 樣子.
- **Counts have a table of their own**, which is asked for new forms too. Without that
  八卷 was read はちまき, the word, and 八巻 はっかん.

Known, and left:

- All kanji of a word are taken in new forms at once, so one that the dictionary has in
  part in old ones is not found: 龍谷大學, listed as 龍谷大学. Of 101,615 spellings made
  from the dictionary with the table, 116 are not found, most for this reason.
- A saved 持って来る is not marked in 持って來た: the rules for the forms of 来る have
  only 来. Its reading is right.

### A tap on a word in old forms answers what a tap on its new forms does

A tap on 讀 of 讀者 found nothing, and one on 者 found もの. `tapInOldForms` in
`lookup-old-forms.ts` asks the same tap for the text in new forms as well. That
answer is taken where it has an old form in it and

- there was none,
- or it has two kanji or more, and reaches further than what the page spells, or as far
  where the page spells only a name, さわやま at 澤山,
- or it has one kanji and the kana behind it, 樂しみ and 靜か. Not with の where the page spells
  a word: 當の stays 當, though 当の is a word. 眞に is しんに now, and three authors' places have
  まことに,
- or, since JTN-293, it is a common word where the page spells only a name of the same letters,
  數 かず and not かずさき, or of those before の, 眞の しんの. The name is second on the card,
  and first before a title, 眞さん.

The walk is as it was, and a text without such a form is asked for once. In 100 text
files of Aozora, 781 old kanji and 5,772 other characters, evenly chosen:

|                                                    | words only | words and names |
| -------------------------------------------------- | ---------- | --------------- |
| Old kanji where a tap found nothing before         | 459        | 177             |
| Now                                                | 30         | 7               |
| Right on 1,203 words that the authors read, before | 183        | 258             |
| Now                                                | 478        | 510             |

The measure is what a tap on the new spelling answers today. Of 774 taps, 763 agree with words only and 698 with names too. What does not:

- **A name over a lone kanji stays** if the new form is no common word: 傳 でん and not 伝 つて,
  與 あたえ and not 与 むた. Until JTN-293 all did, 63 with names, 眞 まこと too. That is reversed for a
  common word: in the 5,414 taps of JTN-293 眞 stood alone 10 times and was the word each time,
  never a person. The card of 真 has the reading まこと too, which authors write, and the name is
  one tap away. The reading over 眞 on the page is not changed and stays まこと.
- **A word that reaches as far stays**: 花瓣 かべん and not 花弁 はなびら. So does 實に at the 實
  of 現實に, though a tap on 現 finds 現實.
- **Old kana is not touched**: 歸つた with a large つ, 相爭ふ. That is 10 of the 30.

Some of the forms are in use today. Of 249,031 sentences in Tatoeba 76 have one, and 9 of
those are read differently, such as 現實 and 犧牲. In Bocchan it is one word, and it gets
worse: 青嶋, the island あおしま, answers チンタオ and is read so, as 青島 is.

With names asked for too, 中嶋さん is the word "island in a pond" and no longer the name,
as 中島さん is; the name is second in the popup. A search for names only is not changed.

A drag asks the tap where it finds nothing, and chooses between a word and a name by the new
spelling too: 澤山 is たくさん. Counts follow their new forms, 三册 さんさつ and 二十五歲
にじゅうごさい, and so does 八卷, which is はちまち to a tap as 八巻 is.

A tap took about a third longer, on average over all of these.

### A word that older books write with a kana less is the word

2026-12-30, JTN-236. 始る had the name はじめ under a tap and nothing over it, 悲む ひ, 恐しい こわ. Older books leave out the
kana behind the kanji that both 始まる and 始める have, or that 悲しい has. The dictionary lists 750 such spellings beside
the full ones, 終る, 変る, 落す and 生れる, and most of those were right. The rest is a list now, `short-okurigana.ts`: 164 words by
their full spelling, of which the short one is made. A word on it is looked up as if the dictionary had the short spelling
too, for the tap, a drag, the furigana and the marks of saved words.

**A list and no rule.** Made from every common word, the short spellings also give うすまれ for 薄れ, ねかし in 寝しずまる, むなしい
in 空いっぱい, たやす in 言語に絶す and つよまって for 強って, たって. The authors' own readings say きまる for 定る in all of 11 places,
うれし for 喜し, いれ for 納れ, and mostly おどす for 驚す. So each word on the list was seen in the texts and read in its
place, or it is a common word whose short spelling has no other reading that comes to mind. **A wrong entry costs more than
a missing one**, and only the places can tell which it is.

**Not in the dictionary's tables.** The list reaches phones over the air, an entry can be taken back the same way, and the
rules below need code in any case.

What keeps it from reaching too far:

- **A listed verb of the same form goes first**, and so does what is listed as it is written: 伝った is 伝う, 集って 集う, 重り おもり and
  苦み にがみ.
- **It has to have the form that is on the page.** The furigana takes a word that cannot have the ending where there is no other, and read
  重たい as かさなたい and 転ず as ころがず.
- **A verb in す is a noun with する** behind a kanji, a number, katakana or a noun half in kana, and before る: 旋動した, 10％動した, まん延し, 満する.
- **って and ったら right behind a kanji, katakana, a letter or a number are not of the verb**: 宗教って, 古墳群って, バス停って, 圭助ったら. The
  dictionary lists neither all nouns nor what is a name, so 立停って and 始って in 芝居始って are given up, 8 places in the books. For the six that are another word as well the
  dictionary is asked: 汚染って and 体重って, but 二歩退って.
- **A short spelling cuts no name**: 千明 in 千明すごい, where 明す would be 明かす. おもる, which 重る is by itself, does as before.
- **A word in kana that can stand behind a name or a noun is not cut**: 明すごい, 明しか and 冷いくら, but 照すごとく and
  冷いくらい. Nor is a noun half in kana, 延しょう, and 苦めの is にがめの.

**Six short spellings are another word as well**, and that one comes second now: 集る たかる, 懐しい ゆかしい, 染る うつる, 重る おもる,
退る しさる and 伸す のす. In the older books all 10 places of 集る mean あつまる, all 17 of 懐しい なつかしい, and authors who give a
reading for 退る have さがる eight times and しさる and すさる once each. In Tatoeba 集る is たかる, once.

**危く is あやうく, "nearly"**, and 危い あぶない: 危く落ちる所. So is it in 危くなる, where あぶなく can be meant.

**Measured** on the built code against master with #272, in automatic mode, the furigana with names and counts off.
Of all places in the texts where the lookup can come to a spelling on the list:

| text                   | characters | places that change |  taps |
| ---------------------- | ---------: | -----------------: | ----: |
| Bocchan                |     40,000 |                  5 |    16 |
| Older books of Aozora  |  4,973,003 |                667 | 2,223 |
| Tatoeba, all sentences |  4,742,127 |                  3 |    10 |

- **The author gives the reading at 115 of the places in the books.** 100 are right now and 3 were before. The list was made from the
  same texts, so new ones will do a little worse. The places in Bocchan and Tatoeba were read one by one, and of the others some 300.
- All five of Bocchan are better: 恐しい twice, 澄した, 染った and 伸して. So are two of Tatoeba, 教った and 待ち暮した; the third is 集る.
- `yarn sweep:render` has 5 of 100 chunks changed, and `yarn check:tap-consistency` stays at 99.0% in automatic mode.
- A tap takes as long as before: 7.7 and 7.8 ms in the middle for Bocchan, 5.1 and 5.1 for Tatoeba.
- 656 names and 348 common nouns that end in a kanji of the list, each before 14 endings such as って, ったら, たち, さん and すごい: a tap on the
  end of none of them is worse than before, and some 90 are better.
- 5,727 forms of the words of the list: 5,672 are found. At the others a word that is listed as it is written goes first, 預り and 集って.
- Seven readers who had not seen the code wrote more than 2,000 sentences, one after the other. Each version failed somewhere: at 照された, 重り and
  開始って, at 古墳群って, 苦めの and the marks behind ％, at 圭助って and 千明すごい, and at 圭助ったら and 汚染ったら, and at 始るんだ. Each has a rule above and a test.

**Accepted, by name:**

- 集る, 染る and 伸す in the sense of today: ハエが集る, 風邪が染った, 敵を伸した. The other word is second in the popup. 病気が重る,
  おもる, and 重って said for 重い.
- A noun in kana and kanji that the dictionary does not have so, before する: せん動した has うごか, よう融した とか.
- A name before kana that the rules do not know, 静って名前, 哀もいる and 美加るすだった, and a kanji by itself before って, この群って.
- 群れている is marked for a saved 群がる as well.
- 立停った has とま, and is たちどまった. 和伸すごい keeps its name under a tap, but has のば over 伸. 雑った is not on the list, since まじ and まざ are both said, and 雑って is ざつ today.
- Of 塞る, 転る, 明す, 覚す and others the authors sometimes read another word: つまった for 塞った, かえって for 転って.

**Left out:** a kana missing inside a compound, 聞返す and 生残る, some 270 places. 減す, which is 減 げん with する: 加減する, 10％減した. 定る きまる, 納る, 喜しい and 驚す, which are read as another word
than the one that their kana make. 連る, 親む, 温る, 薄る and 寝す, which take apart 連れって, 母親みたい, 生温い, 薄れ and 寝しずまる.

### A tap does not answer with the end of the word before it

A tap takes the longest word around it, and that word could begin inside the one before:
in それであなたは a tap on は answered たは 他派, in しまったこと one on こ answered たこ
(JTN-246). In 4,000 sentences of Tatoeba 920 of 69,105 taps answered with a span that
the tap on its own first letter does not agree with. Two rules, in
`word-and-particle.ts`:

1. **A span that cuts a word gives way to it.** The first letter of the span is tapped
   (`wordThatIsCut`). If that finds a word which begins earlier and ends inside the span,
   a tap on the first letter of _that_ word finds it too, and only a particle is left
   behind it, the answer is the word, あなた, or the particle, は. The letter left may be the
   front of から, など, なら, より, だけ, たち, かな, です and a few more
   (`BEGINS_WITH_WHAT_IS_LEFT`), and then that is the answer: a tap on か in しないから finds
   から, and not ないか 内科.
2. **A span does not begin with the た or て of a form.** Behind っ a span of two letters
   or more that begins so is no answer, except たって and expressions. Names follow this
   rule and the first one too.

Counted against master with #261, with every tap in automatic mode, in which the reader
starts, and in word mode. The rules were chosen on the first set; the index of Tatoeba
judges both. The books have no index, and their changed taps were read one by one:

| 4,000 sentences each | Mode      | Taps changed | Better | Worse    | Right both ways | Neither |
| -------------------- | --------- | ------------ | ------ | -------- | --------------- | ------- |
| Tatoeba, first       | automatic | 371          | 329    | 0        | 8               | 34      |
|                      | words     | 402          | 359    | 0        | 7               | 36      |
| Tatoeba, second      | automatic | 404          | 373    | 0        | 6               | 25      |
|                      | words     | 412          | 384    | 0        | 2               | 26      |
| Books                | automatic | 754          | most   | about 12 |                 |         |
|                      | words     | 818          | most   | about 12 |                 |         |

Most of "neither" is better as well, に and not 蟹 in 明らかに, where the index has one word.
A tap takes about 8 % longer in the middle, and 3 to 7 % for the slowest twentieth.

Where the first rule does not apply, each with a test:

- **Words that stand behind others as they are** (`STANDS_BEHIND_WORDS`): には, ないで, そうだ,
  ましょうか, こんな, よう and what begins with it. The dictionary has a longer word before them,
  一般に before には.
- **のだ and かな behind a sentence** (`ENDS_SENTENCE`): そうなんだ, where そうなん is 遭難 to a tap, いいんだ,
  ないかな and どこかな. Behind a noun it is だ and な that are left, 盛んだ and 静かな.
- **A lone た or て is not what is left.** It was right in 三年経つて and まいとした, some twenty places of the
  books in old spelling, and wrong in たくさんいた and 見てくれたの, which people say.
- **What is left is not in the dictionary**: お疲れさまでした, ように. The tap stays as it was, or
  a drag would cut でした.
- **The word that is cut is な and a letter more**, なう in 好きなうた or なあ in 大切なあね.

A tap is three walks at the most, never a chain from word to word. A text in old forms
is tapped twice, as before, so it is six there.

What gets worse, and is accepted:

- The books: 授けられし|もの, 騒ぎだ|のに, なわ|が for わが, なま|で for までに, 天地返し|と for とは, and in word
  mode きのこ in 生活向きのこと. In どなったってしようあるか six taps answer ったく, where たって and しよう were
  right; 言ったってしょうがない and the like are not changed.
- A drag asks the tap, so 735 of 77,071 change, most for the better: は and あなた, not はあ and
  なた. In more pieces than before are そうで behind なった, にも in 今すぐにも, かの where it means
  "that", しばし in もうしばし, and やう in old spelling.
- いくつか|ね keeps the junk it had, つかね, for the sake of いくつかな. In kana さびしいときがつづく loses
  とき, for the sake of おいしいと気がついた.

Known, and left: about 550 of the 920 taps stay as they were, and for 248 of them no tap
shows the word before. The two examples of the issue, くやんだ and めのこ, stay as well: what くやんだ leaves in
front, はじ, is a word too, 恥. いったいどうして was 胎動 and is 異動. In 静かな the tap on な is on the right letter,
but its first entry is the な that forbids.

### A tap leaves the word of the page in front of it whole

2026-12-31, JTN-269. A tap on 前 in 朝食前に answered 食前, one on 中 in 旅行中 行中, and on 達 in 男の子達 and 友人達 子達 and 人達. Each is a word, and it begins
inside the word before it. A page goes from left to right and takes the longest word first, so it has 朝食, 旅行 and 男の子 there: it was right in 615 of
the 623 places in Tatoeba. The tap now asks it, with the functions that write the furigana (`wordOnPageAround`). If the page has a word that the answer
begins in and runs out of, the places inside that word are closed and the tap is done again (`word-cut-by-tap.ts`).

The page is not always right, 泰/軒先/生 and この間/違い, so it is only asked where the word in front is common, and has no number, 何, a cut-off 御 or
a 末 behind it, as in 先週末. That is enough where the answer is an uncommon word. A common answer, or one whose own word is common as in 日本人気がある, has four conditions more, each with what it is worth in
taps, won and lost, if it alone is left out:

| condition for a common answer                         | Tatoeba | 8 of 12 parts of the books |
| ----------------------------------------------------- | ------: | -------------------------: |
| the kanji begin with the word in front, not 泰軒先生  |   +8 −6 |                    +19 −30 |
| a suffix is left behind, 達 in 友人達, not この間違い | +16 −26 |                    +20 −16 |
| no prefix is cut off, 全 in 全人類 and 諸 in 諸国民   |  +6 −18 |                     +5 −13 |
| no two whole words, 高校 and 生活 in 高校生活         |  +10 −5 |                      +3 −5 |

Every tap around the places where an answer and the word in front overlap, against master with #287, in automatic mode, in which the reader
starts. The index judges Tatoeba, all of it; the changes in the books were read one by one:

| the answer was   | Tatoeba, won | lost | books, 8 of 12 parts, better | worse |
| ---------------- | -----------: | ---: | ---------------------------: | ----: |
| an uncommon word |          422 |   13 |                          175 |    22 |
| a common word    |          110 |    8 |                           72 |    13 |
| a name           |            8 |    0 |                           23 |     8 |

Another 16 taps in Tatoeba and 13 in the books are as wrong as before or not judged. Word mode changes in the same way but for the names. 432 of the 623
places are mended. 女王様 is lost by the index only, which has 王様 there, and so is 日曜日毎に.

A tap makes 145.9 queries for 145.3 and takes 9.8 ms in the median for 9.7, 10,447 taps with both versions in turn. In runs of three kanji or more it is 169.2 for 166.3 queries and 12.2 ms for 11.5.

**120 sentences** by a reader who had not seen the rule, 80 modern and 40 in the style of older books: 15 taps change, 12 better, 1 worse and 2 wrong before and
after. The reader then tried 109 compounds of three kanji and two, and that brought the condition of the two whole words: 高校生活, 発表会場 and 契約書類 had lost
their second word, as 高校生 and 活 are both in the dictionary. The two texts hardly have them, and what is given up, 民主党員, 被告人達 and 映画館内, answers what it did before.

**Accepted, by name:** 米軍人, 税法案 and 最長老, where both halves are words; 大口叩き, 大盛会 and 最適任, whose front is a common
word too; お見積書; 今夜半, 昨夕方 and 明朝方, now 半 and 方; and in the books 西洋間, 好機会, 他方面, 国内戦, 皆無人, 古書類 and 大物見.

**Still wrong:**

- **A number in front**, 80 of the 623 places: １時間半, 第一段, 第二次世界大戦後, ３度目. Numbers and counts have rules of their own.
- **A word in front that is not marked common**, 61 places: 級友達, 毎食後, 学寮長, 英語学者. The books have 千世子 and 一太郎君 there, where the page is wrong.
- **A common answer that fails a condition**, 40 places: 来日中, 亡命中, 昨日本を and 民主党員.
- **先月末 and 毎月末** have 月末, the price of 先週末 and 今年末.
- **A name in front where names are off** is no word of the page, so nothing is asked.

**Rejected:** to trust the page always. Common answers lose 426 taps and win 204, the same as in JTN-261.

## Rejected

### Rejected: a name-frequency floor in the furigana resolver

The standing ruling on 後味 was that nothing separated a name that should win
from one that should lose, because 高遠 → たかとお scored identically and had
to keep working. The frequency column built since looked like the missing
discriminator: 後味 → ごみ has no count at all, 高遠 → たかとお has 4 of 4.

It is not. The picker's floor is 0.6 share over 5 sightings, and **4 is under
5**, so the same floor rejects 高遠 as well. The only test that separates them
is "has any count at all", and that is the one thing already refused above:
zero is the absence of evidence, not evidence against a reading. Fixing 後味
this way would have been a single sighting deciding a reading.

What fixed it instead was the exact-spelling tie-break recorded above, which
needs no counts.

### Rejected: reading `name_type` as the comma-separated list it is

`computeAutoNameConfidence` compares JMnedict's `name_type` against one type at
a time — `topType === "surname"` — but the column holds every type the entry
carries. 23,669 of 743,184 rows are multi-typed, and 15,392 of those are
`place,surname`, so the commonest ambiguous shape in the dictionary scores as
though its type were unknown. `scoreFuriganaNameMatch` in `furigana.ts` splits the same
field correctly, so the two scorers disagree about the same data.

Correcting it, taking the lowest applicable term because a spelling that is both
a place and a surname is less certainly a person's name here: **one** of 67,299
surfaces changes, and it changes for the worse — 右左 みぎひだり → うさ, whose
type is `surname,given` and so earns the full 18 it was accidentally being
denied. Nothing improves.

So the zero a multi-typed name gets by accident is load-bearing, and the honest
state is a known inconsistency left in place. Whoever fixes it properly will
need the evidence this scoring does not have: 右左's うさ, like 後味's ごみ, has
no observed use, and that is the test nothing here is allowed to make.

### Ranking a word's readings by frequency instead of taking JMdict's first

**Measured 2026-10-01 and rejected. `yarn check:reading-order` re-runs it.**

36,954 entries list more than one reading and the furigana pass always prints
the first row (`entryKana` keeps the first by rowid). The name-frequency work
made that look like the same defect names had — an arbitrary pick among
candidates — so it was checked rather than assumed.

**It is not the same defect.** JMdict orders an entry's readings editorially,
most prevalent first: 今日 is きょう / こんにち / こんち / こんじつ, 行く is
いく / ゆく,
明日 is あした / あす, 昨日 is きのう / さくじつ. Taking the first inherits a
human judgement. JMnedict orders a spelling's readings in gojūon — alphabetical
— which inherits nothing, and that is the whole reason names needed a new data
source and words do not.

Two measurements:

- **Against JMdict's own per-reading `common` flags.** Of 36,954 multi-reading
  entries, **35** have a first row that is not common while a later one is, and
  all but a handful of those are the same reading written in two scripts —
  ズキズキ/ずきずき, クジラ/くじら, タコ/たこ, アジ/あじ. The ordering agrees
  with the flags 99.9% of the time.
- **Against usage**, via the JPDB frequency list (anime, novels, visual novels)
  already cached for `yarn build:jlpt`. Of 1,858 common multi-reading entries
  JPDB can speak to, the first-listed reading is the one it records in **1,809
  (97.4%)**. 29 of the rest differ only in script. That leaves **20 genuine
  disagreements, and they are the argument against switching**, not for it:
  JPDB records こかくまんぞく for 顧客満足 (こきゃく is correct), すいちょう for
  水鳥 (みずとり is far commoner), ろうまん for 浪漫 (ロマン, the ateji's whole
  point), けんきゅうしょ for 経済研究所 and しんりょうしょ for 診療所 (じょ in
  both). Ranking by it would regress every one of those.

**The data cannot answer the question anyway.** JPDB records exactly one reading
per spelling, so it can never say reading B beats reading A — only which reading
it happens to hold. For 水鳥 it holds すいちょう and nothing for みずとり. A
per-reading comparison needs a source that counts both, and no such source is in
the repo.

Where JPDB does have a point — 七 なな over しち, 四 よん over し, 皆 みんな over
みな — the right reading depends on whether the character stands alone or heads a
compound, which a fixed per-entry ranking cannot express either way.

**Do not re-derive this.** The first-listed reading is a real signal, the
obvious replacement is measurably worse, and the measurement is one command.

### Rejected: two more rules for a span that begins inside the word before

Both were counted for JTN-246, beside the two rules that were built.

- **A whole word may be left behind the one that is cut** (since JTN-269 between kanji, where the page has that word), and not only a particle, where
  the span is shorter than the word before. 92 taps better and 11 worse, and no
  narrower form of it did better.
- **A span is refused if what it leaves in front stands neither as a word nor as several**,
  which would mend くやんだ and きりわかって. 20 better and 1 worse, of which about 10 are
  not mended by the built rules, for a second lookup on up to 47 % of all taps.

### Alternatives weighed on 2026-09-28 and not taken

Four reader bugs were fixed that day, and each had a wider option that was put
to Sam and declined. They are recorded so the wider one is not proposed again
as if it were new.

- **Numbers: refusing the name reading without composing one.** Would have left
  四十三 with no furigana at all and a tap on it finding nothing — a wrong answer
  replaced by no answer. Composing was chosen because it is the only option that
  leaves the number readable, at the price of 一二三 losing ひふみ.
- **置いとく: also refusing a name reading to any lone kanji followed by kana.**
  Would fix more of this class, but this novel is full of names and a
  single-kanji surname (林, 森) would lose its reading. The contraction rule
  alone settled the reported case, so the name path was left alone.
- **Bookmarks: matching the tap exactly.** Kana respellings and particle swaps
  as well as deinflection, so anything tappable would highlight. Declined for
  now as more work on the per-slice render path than the reported cases need;
  deinflection alone covers a bookmark saved from inflected text, which is
  nearly all of them.
- **たまらず: hunting for a rule that separates 堪る from 溜まる.** Declined before
  it was attempted — see **Not a bug** below. The measurement would likely have
  come back empty, and commonness is the right default.

### A character cap on how far a word's kana tail runs

The first attempt at closing okurigana tails bounded them by length —
`MAX_OKURIGANA` at 2, 3, 4, 5, 6 — and the gate reads 142, 136, 133, 131, 131.
Straight monotone improvement, and wrong: the longer caps score better precisely
because 倒してや proves itself a word, closes や, and lets してやった win every
tap inside it, which is six taps agreeing on junk. The bound that works is one
inflection step, not a character count (see above); the length cap survives only
as a cheap outer limit.

### A morphological analyzer for the remaining overlaps

Considered and declined for the reader: kuromoji.js with IPADic is 12MB+ of
dictionary shipped into the app and loaded per slice, for the last couple of
points of a self-consistency metric. The okurigana half of the problem turned
out not to need it at all — JMdict's own part-of-speech tags plus one lookup
settle whether kana is a tail or a word. Revisit only if reading throws up cases
a person actually hits.

### Instrumenting real taps to find out whether this matters

Proposed and dropped: logging where in a matched span the finger lands, over a
week of real reading, to learn whether the junk spans are ever reached. The
failing taps are things like the ま of 死ぬまで and the second kana of 囃した —
positions a reader has little reason to touch, since you tap the word you do not
know. Not worth a build and a week of attention.

### Gating deinflected candidates on JMdict part of speech

The obvious cure for だったそう → 脱退: a candidate reached by stripping an
i-adjective ending asserts its result is an i-adjective, so an entry tagged
`n, vs` should not satisfy it.

**It does not work.** The rule table's `typeIn`/`typeOut` masks are internal
chaining state, not claims about JMdict's classes. Passive, causative and
potential forms deliberately output `V1` because they conjugate like ichidan
verbs, so 叱られた reached 叱る (`v5r`) with a `V1` mask and the gate rejected it.
来る is `vk` but the generic past rule reaches 来た as `V1`. 236 taps changed and
most were worse: every passive, every ～ば conditional, 来た, 持って来た,
帰って来た, 出て来た, 連れて来た. Do not try this again without first making the
masks mean what JMdict means.

### An anchor index and slot matcher for set phrases

Built in `bd5d799` and `c700a80`, reverted in `cef58de`: ~500 lines indexing
every expression by a kanji pair and verifying it against typed slots. It was
unnecessary. The walk already deinflects, so most of what it "fixed" already
worked, and the part that did not — a respelled word and a swapped particle —
turned out to be about a hundred lines inside the walk. Its one unique ability
was scanning a slice with no tap, to mark phrases on the page, which nobody had
asked for. Measure the existing path first.

### DP segmentation of the tap span

Tried in an earlier pass. `findBoundaryWord` prefix expansion and suffix
extension are load-bearing — DP regressed 若い → くもる and 姿勢 → 姿, and
DP-snapping kana runs took tap consistency from 97.6% to 88.3% (measured
against the gate as it stood then).

**A division by word counts was taken later, but only to refuse an answer** (JTN-288, "An answer that is cut out of the words of the page is
refused"). It never chooses the word itself, which is what lost 若い and 姿勢 here.

### Tuning the kana-only suffix penalty

Claimed as the cause of a むくれている misparse and falsified: varying it 30/15/0
gives identical results, because both competitors extend the same distance past
the tap and the penalty cancels. The driver is `hasCommon` +120 against +100 per
character of length.

### Set phrases the book spells differently from the dictionary

A book writes a phrase the way the sentence wants it, so the text often carries
a spelling or a particle the entry does not.

**Inflection was never the gap.** The walk deinflects the whole substring, so
腹が立った, 飯を食っていたら, 頭を下げなければ, あぐらを掻いて and しらを切る all
resolved before any of this was written — 87% of the corpus's 411 multi-token
expression occurrences were already reachable from the phrase's first character,
89% from any character inside it. Measure before building here; see Rejected.

**A word spelled in kana** (`04a235e`). 気を持たせる appears as 気をもたせる, which
matches neither the entry's kanji form nor its kana form きをもたせる. A substring
holding exactly one kanji is also tried with that kanji written as its readings.
Guards: at least four characters, because 気が rewritten is きが, the common word
飢餓, and 中から is 中辛; and the entry found must contain the kanji that was
rewritten, without which the kana lands on whatever else shares the sound —
出てき on 水滴, 死んだん on 診断 — costing 1.6 points of consistency on its own.
Five corpus taps change, both distinct cases improvements.

**A swapped particle** (`7109607`). 目の玉が飛び出る appears as 目の玉の飛び出る,
役にも立たない as 役には立たない. One particle at a time is replaced by an
equivalent: の→が for a relative-clause subject, が/は/も among themselves, に↔へ.
Not を, で, と or から, which carry case rather than register. Guards, each from
a measured failure: the entry must be `exp`, or 1161 corpus spans reach a real
entry and 240 of those are common nouns sharing a sound (のか→画家, はい→害);
a literal reading of the same span wins outright, or にしては is answered with the
commoner にしても; at least four characters, a kanji somewhere in the span, and
never a swap at index 0, since a leading particle governs the phrase before the
span (宿屋へ連れて来た was reaching につれて). Thirty-seven corpus taps change, 19
distinct, every one a span rescued from junk into a phrase.

**JMdict's idiom tags are not a usable filter here.** 目の玉が飛び出る,
気を持たせる and 発破をかける are all plain `exp` with no `id` tag, and
`id`/`proverb`/`yoji` together fire five times in 40,000 characters of corpus,
catching none of the idioms that actually come up. `exp` is the tag that works.

### A word the page writes in kana is the word, unless it is grammar

Reported 2026-11-08 from 天使の梯子: nine words saved in the reader, eight with
no highlight anywhere. Seven of them — くくる, かえって, ふすま, すなわち,
せいぜい, よほど, とりつくろう — were stopped by one line, the rule that a kana
match of an entry the dictionary also writes in kanji is not evidence unless an
inflection was undone. It was written so a bookmarked 事 would not light up
every こと, and it caught the language with it: kana is simply how those words
are written.

`uk` cannot sort them. 事 carries it and 襖 does not, and 俺 — 211 of the spans
this change adds — does not either. What sorts them is two tests the rule now
makes instead of one:

- **The surface is not a formal noun or a particle.** `GRAMMATICALISED_KANA`
  names that class, closed and short, plus a formal noun carrying a case
  particle, because ことに in 「ことにする」 is こと + に and not 殊に. Suffixing
  is tested rather than prefixing: はずかしい starts with はず, ようやく with
  よう, ものすごい with もの, and all three are words a reader may save.
- **The reading is not purely Sino-Japanese.** A kun reading written in kana is
  an ordinary spelling — 俺/おれ, 襖/ふすま, 親父/おやじ, 入る/はいる. An on
  reading is a two-mora syllable shared with half the language, so without this
  test 過渡 lit every か+と, 茶 every ては contraction, 労 every volitional ろう,
  内科 every ない+か and 蛇 every だ+は. Those five alone were 57 of the 70 junk
  spans the first version let through, and the test costs none of the words a
  reader had actually saved.

Measured against the proxy list over `test/corpus/bocchan.txt`:
**7,105 → 8,086 painted characters, 19.0% → 21.7%**, 3,991 → 4,419 spans.
**+433 spans, −5.** The additions are led by おれ (211), みんな (22), おやじ
(18), すぐ (17), いたずら (11), もし (9), まるで (7), はいる (7), ほか (6),
つら (6), はずれ (5) — every one of them a word this novel writes in kana and
the reader could not highlight at all.

**The residue, named.** About sixty of the added spans are a kun reading that is
also a boundary: だか over だ+か (高), たから over た+から (宝), はす, はか, はや.
Nothing local separates them, which is the same wall the tap's kana-run junk
runs into, and the same analyzer would take both.

### A segment may not start inside a kanji run and reach past it

The eighth unpainted word, 植物, is written in kanji and clears the rule above.
It was dropped by the other gate — the characters have to be a word HERE — and
the reason is that `segmentRun` is a whole-run DP whose `best[i]` depends on the
entire suffix after `i`. 物の名 and 前に are both real entries, so

    植物の名前だ。          →  植物 / の / 名前 / だ / 。
    植物の名前に詳しかった。  →  植 / 物の名 / 前に / 詳 / し / かっ / た / 。

9 + 4 beat 1 + 1 + 4 and six characters of unrelated text un-painted a bookmark
at the start of the sentence.

A word may begin part-way through a run of kanji — 大学生活 is 大学 + 生活 — and
it may trail off into its own okurigana — 毎朝励み is 毎朝 + 励み, which an
earlier and stricter version of this rule broke. What it may not do is reach on
into the NEXT kanji, because that fuses two words. 物の名 starts inside 植物 and
swallows 名, so it is refused; 前に is left alone and does no harm once 植物 is
whole.

Measured over the same corpus: **+25 spans, −5**, and the five are read.
制 → 制服 and 昼 → 昼飯 are the rule working — a word cut off at a run boundary
now reaches its whole compound. 朝 and 手の平 lose their boxes to longer
neighbours. 持て余している → 持て is the one genuine loss, accepted.

### Four tap defects from one page of 天使の梯子

Reported 2026-11-08 with the bookmark cases above. All four measured together,
one sweep: **12,455 taps over `test/corpus/bocchan.txt`, 313 change, 184
distinct transitions**, `check:tap-consistency` **98.0% / 125 → 98.1% / 118**.
Two taps stop answering, both junk — 捺った, which is not a conjugation, had
been answering 突く, and a bare れ had been answering 流. Nothing else loses an
answer and nothing newly gains one.

- **A single kanji before another kanji was sorted by reading pattern alone.**
  `maybeSortSingleKanjiTapEntries` returned `scoreSingleKanjiEntryForTap`
  instead of adding it to `scoreEntryForMatchedSurface`, so commonness, exact
  surface, headword spelling and the −240 counter penalty were all dropped for
  that one shape. 腰 in 腰揉まして answered 腰/よう, the counter for swords,
  which is not even a common entry; 腰が痛い and 彼の腰は were right throughout,
  because neither is a single kanji followed by a kanji. The pattern score is
  now a tiebreak on top of the base score, which is what it reads as.

- **A deinflection the entry's part of speech cannot take.** 甲乙 is a noun, so
  けっこうおてんば cannot be こうおつ in its imperative — but the tap only ever
  asked this of a guess, through the much coarser "is this an inflecting word
  at all", while the painter has asked it of every match since
  `entryAdmitsInflection`. It now asks the same question of every deinflected
  candidate, using the candidate's own `entryMask`.

  **The suru-noun strip is exempt, and that exemption is the whole reason this
  was rejected before.** That rule takes a verb off the end and hands back
  whatever stood in front, which is legitimately a noun, an adverb or an
  adverbial phrase that the rule's mask does not describe; asking it there
  takes 正直にしていれば from 直に to nothing, exactly as the earlier note
  predicted. Most of the 313 changed taps are this gate: なった ナウ → 成る,
  こうして 皇室 → 斯う, よかろう 宵 → 良い, 勝てなければ 勝る → 勝つ, 極まってる
  決まって → 極まる, きて 斬る → 着る, しらない 汁 → 知る, しなく 市内 → 為る,
  がき 額 → が, へく 塀 → へ.

- **A span may not begin in hiragana and run on into katakana.** The change of
  script is a boundary the walk cannot otherwise see, so その下にキリムが was
  read as にキ (二期) and にキリ (煮切り) — a particle fused to the front of a
  loanword. Katakana into hiragana stays open, because that is how ググる,
  サボる and ノックする are built, and the long vowel and iteration marks are not
  counted as katakana because they attach to kana of either script (ねー). Nor, since
  JTN-245, is a vowel, a small kana or ン that stands alone: へエ, ちょッと.

- **A deinflected answer now also offers the word the page spells.** 駆られる is
  entry 1636460 in its own right as well as the passive of 駆る (1244840), and
  the tap returned only 駆る — so the saved-word pill appended beside it was
  labelled 駆られる too, two pills saying the same thing, which is the outcome
  "A tap offers the bookmarked word inside its own span" was written to avoid.
  The as-written entries are appended, never promoted.

  **Scored on the candidate's own entries, not the merged list.** Scoring the
  appended ones moved 毎朝励み off the noun 励み and onto 励む — a different
  answer, not a longer one, and it cost the 励み/励む pill the earlier work
  exists for. The gate read 97.5% / 143 until that was separated.

### A kanji standing on its own is read kun

(Since JTN-190 only where no word read on is the usual one: see "A lone kanji is the word it is the usual
spelling of". 案, 円, 京, 一, 財 and 願 below are あん, えん, きょう, いち, ざい and がん now.)

The ruby over 娘 said じょう where tapping it said むすめ. JMdict holds two
common entries spelled 娘 — 1355930 じょう, the "-ess" suffix, and 1531190
むすめ — and `batchLookup` picks one `DictMatch` per word by a rank before any
scoring runs. A single kanji always heads its own entry, so the `headsEntry`
term is deliberately limited to compounds, and with both entries common every
term tied: the ruby fell to whichever row the database returned first.

The rank now also asks whether the reading is a **kun** reading of that kanji.
A lone kanji is read kun far more often than on, because an on reading of a
single character is normally part of a compound — and if the page meant a
compound the surface would be longer. It is the preference
`scoreSingleKanjiEntryForTap` has applied on the tap side since the single-kanji
work, so the ruby and the tap agreed here, which was the whole of this defect. (Of two kun
readings they took different ones from JTN-199 to JTN-190, 床 ゆか and とこ.)

Measured with `yarn sweep:furigana` over all 67,299 corpus surfaces:
**52 change, none gained a reading, none lost one.** Led by 人 じん → ひと,
which alone is most of what the render sweep sees, and 仏 ふつ → ほとけ, 前 さき
→ まえ, 瓦 グラム → かわら, 米 メートル → こめ, 裏 うち → うら, 頭 とう →
あたま, 風 ふり → かぜ, 畳 じょう → たたみ, 札 さつ → ふだ, 印 いん → しるし,
角 かく → かど, 異 い → こと, 薄 ススキ → うす, 蝦 かえる → えび.
`yarn sweep:render` moves 65 of 100 chunks, which is 人 reaching the page.

**Named and accepted**: 案 あん → つくえ is a loss — 案 alone is the plan, not
the desk. 架 たるき → か and 財 ざい → たから are lateral. 一 いち → ひと,
円 えん → まる and 京 きょう → みやこ look like losses in a word list and are
not: a single-kanji run only arises when kana follows, and 一つ, 円い and 京の
are exactly where the kun reading belongs.

**Rejected: ranking by `commonForm` instead.** 娘 is marked common on むすめ's
entry and not on じょう's, so the flag the resolver already carries fixes the
reported case on its own — 37 surfaces change, including 瓦, 米 and 数. But it
is a statement about spellings, not readings, and it hands every tie to
whichever reading JMdict marks common: 勢 いきおい → ぜい, which the
`headsEntry` note already names as the outcome that term was narrowed to avoid,
plus 問 とい → もん and 願 ねがい → がん. The kun test fixes those three and
娘 together, and leaves 勢, 問 and 願 where they were.

### 彼の is 彼 and の, not あの

The furigana over 彼 in 彼の was あ, and a tap answered あの, "that". The dictionary lists 彼の as
a rare spelling of あの, which is a common entry, and also as かの. The longest surface wins, so
two ordinary words lost to one that nobody writes this way.

A kanji word and the particle after it (の, が, を, に, は, へ, と, も, や, か) are now those two
words, and an entry that only looks like them is no answer (`word-and-particle.ts`). The word has
to be the usual spelling of a common entry. Four things stay:

- **Everything, where the whole is a usual spelling of a common entry**: 実に, 先に, 我が.
- **An entry read as the two are**: なんの for 何の, where どの goes.
- **An entry read as the word is without the particle**: にわか for 俄か, beside 俄.
- **An entry read as the first common entry that the word heads**, with the particle: いつか for 何時か.
  何時 is a rare spelling of いつ and the usual one of なんじ, but いつ is the entry it heads first. (The
  furigana puts なんじ over 何時 alone, since JTN-199.) So do 何方も, 何方へ and 如何か stay.

The same あの is in 彼の人, which the dictionary lists under あの人, and it took 彼の人生 apart as あのひと
and なま. Where nothing is left of 彼の, a longer entry goes too in two cases:

- **Its first spelling writes that part in kana**: 彼の人, 彼の方, 彼の子, 彼の娘, 彼の世, 彼の国, 彼の様 and
  彼の世千日此の世一日.
- **It is read with the word and without the particle.** That is 誰がし alone, listed under 誰それ
  だれそれ, which stood over 誰がしていますか.

The others stay: 彼の地 かのち, 彼の岸, 彼のさん あのさん, 誰がために たがために, 天の川 あまのがわ, 陰に籠る and so on.

Of the spellings that are a word and a particle 31 lose an entry, 29 of them all:

- 彼の, 誰が (たが), 己が, 私か (ひそか), 天の, 長の, 下に (しもに), 外に (ほかに), 陸に (ろくに), 陰に, 陰か,
  随意に (まにまに), 正面に (まともに), 細目に, 将に, 因に, 並に, 具に, 宛も, 諸に (もろに), 一に (いつに), 円か
  (まどか), 幾何か (いくばくか), 直と (ひたと), 少と (ちっと), 側か (ほのか), 所か (どころか), 姉や (ねえや), 蜂か.
- 何の keeps なんの and loses どの, 真に keeps しんに and loses まことに.

The furigana, the tap and the drag all ask this. A drag over exactly such a spelling answers the
words first and then, last, what it could be as one: 因, に, 因に ちなみに. It is the one way left to
those entries. The marks of saved words ask it too, since JTN-227.

An outside answer decided it. Tatoeba's sentences come with a list of their words made by hand,
and of 154,028 such lists:

| spelling                               | as word and particle | as one word |
| -------------------------------------- | -------------------- | ----------- |
| 彼の                                   | 4,872                | 0           |
| 誰が                                   | 274                  | 0           |
| 下に, 外に, 陰に                       | 183                  | 0           |
| 陸に, 天の, 私か, 長の, 随意に, 正面に | 19                   | 0           |
| 何の, which keeps なんの               | 9                    | 183         |
| 己が, 真に                             | 2                    | 4, all 真に |
| 何時か, which stays                    | 3                    | 0           |

The other 17 are not in it, and 真に keeps しんに. The longer 彼の人 and its like stand in 82 such
lists, and in none as one word.

Old prose has the rare words, and even there they are few. In 259 Aozora works, 5.3 million
characters, 彼の stands 1,151 times without a reading of the book's own, and 20 times with one:
か 14, あ 4, かれ 2. A reading in the book is shown as it is and is not touched by this.

**Accepted, by name:**

- **外に is そと + に, also where ほかに is meant.** All four in Bocchan mean ほかに, 外に大きな箱を
  四つばかり. In a sample of the Aozora works 17 of 23 mean そとに, and in Tatoeba every one is
  外 + に. The spelling cannot tell the two apart.
- **細目に is さいもくに where it was ほそめに, and was right**: all 13 in the works above mean a door,
  or in one an eye, opened a crack.
- **長の is たけの where it was ながの.** Three of the 4 there are ながの, 長の年月, and were right. In
  信長の it is wrong before and after.
- **将に まさに, 因に ちなみに, 並に ならびに, 具に つぶさに, 宛も あたかも, 諸に もろに, 円か まどか, 直と ひたと and
  幾何か いくばくか** are lost as words, and 己が is おのれが where it was おのが. In those works, without a
  reading: 将に 5, all of them 将 + に, 因に and 並に 1 each, 己が 29.
- **彼の人 is かれのひと where old prose means あのひと**, 彼の人はあんな癖を. Four of 9 there, against
  人生, 人柄 and 人間 in the rest. Tatoeba has it only as 彼 + の.
- 一に is no longer いつに, which a tap on に in 十分の一に answered.
- **何時か is いつか also where なんじか is meant**, 今何時か分かりますか, as it was before. Tatoeba's three
  are all なんじか, and in the Aozora works 5 mean いつか and 4 なんじか.
- Over a lone kanji the furigana and the tap can read differently, ちょう and おさ over 長 (both ちょう since
  JTN-190). They did before, and 長の, 将に, 因に, 諸に, 天の, 具に, 宛も and 直と now show it.

**Not mended:** 彼の地 still cuts 彼の地位 and 彼の地図, 彼のさん cuts 彼のさんざんな, and 何の様 and 何の道, which are
どのよう and どのみち, cut 何の様子 and 何の道具. And 1に with a digit is still いつに on a
tap. In 誰がして the furigana and the tap on 誰 are right, but a tap on が answers がして as one word, as
it does in 母がして.

**Rejected: only for a pronoun**, 彼の, 誰が, 何の and 私か. It keeps 外に and the adverbs in に, and
leaves しも over 下 in 下に, which is した or もと in 441 places of the same works.

### また聞きたい is また and 聞く, and not the noun また聞き

The dictionary has また聞き, "hearsay", また貸し and また借り, and また上 and また木, which are 股上 and 股木. So また聞き返した, また聞きたい, また貸して, また借りる and
また上がる had the nouns' readings (JTN-270). In all of Tatoeba and 25,393 lines of books また or 又 stands before a kanji 1,520 times. Five of these are such a noun, all
written 又. Eight in kana were taken for one, and none is.

So with また in kana it is また and the verb, except before を, の, は, が, で, だ, なので, a form of する, 禁止, 厳禁 and the end of a clause,
`BEHIND_MATA_NOUN`. また上 and また木 are never the noun,
and 又聞き always is. `isSeveralWordsHere` tells it, as for 今日は, so the tap, the drag, the furigana and the marks go by it.

**Accepted:** before anything else the noun loses, また貸しについて and また聞きらしい. At a comma また聞き、 is 聞く, but a mark does not see the comma. The rule is short on
purpose, since the noun is in kana nowhere in these texts: a longer list of what stands behind it was written and taken out.

### 今日は is きょう and は, and ことに is こと and に

The dictionary has 今日は as こんにちは only, and a book had こんにち over 今日 in every 今日は雨だ (JTN-192). A tap answered "hello".
今日は and 今晩は are the greeting now only where **nothing of the clause follows** (`isSeveralWordsHere`): before 。, ！, ？, 」, ）, ――, … or the
end of the line, and not before a comma. In front anything may stand. The tap, the drag, the furigana and the marks go by the same. In HTML
`characterBehind` says what follows, past spaces, and a paragraph, a heading, a list item, a table cell and a `<br>` end the line. 今日は 雨だ
is "today".

| 今日は shown as こんにち     | before | after |
| ---------------------------- | -----: | ----: |
| 1,234 places in Tatoeba      |  1,234 |     1 |
| 253 places in the books here |    253 |    15 |

Of those 15 ten are the greeting. The others are "today" at the end of what is said, どうしたんだろう、今日は」, and stay wrong.

**ことに is 殊に where a clause begins**, 音楽、ことにクラシック, and behind は, が, に, も, で or を, 月夜はことに低い and
中でもことに美しい. Elsewhere it is こと and に, also behind て, ってことになった. In the books and Tatoeba 10 stand right behind は, が or に, no noun
among them, and none behind the others. A verb that takes に says otherwise, 全力でことに当たる (`TAKES_NI`). None of 54 in those texts
has the adverb, but none stands behind a particle either. Tatoeba has the
adverb once in 1,442, but the books have it in 125 places at the start of a clause, which a review found, and nearly every line read there is the adverb.

**Twelve kana that are a word and a particle on a page**, and one word in the dictionary, are only those words
(`SEVERAL_WORDS_IN_KANA`), beside 彼の above and by the same function. So the tap, the drag and the marks have it at once. The furigana has
nothing over kana. The index of Tatoeba decided each, over all 152,364 sentences, where the kana begin at a word:

| kana                               | the entry                    | places | meant |
| ---------------------------------- | ---------------------------- | -----: | ----: |
| それを                             | それを "even so"             |    974 |     0 |
| ここに, そこに                     | 個々に, 底荷                 |    967 |     0 |
| ほうが                             | 邦画                         |    427 |     0 |
| かと                               | 過渡                         |    291 |     1 |
| ものは, したもの                   | もの派, 下物                 |    379 |     0 |
| うちに                             | 打ち荷                       |    137 |     0 |
| なのか, さんと, ここの, ところから | 七日, 三都, 九, "from where" |    220 |     0 |

- **In kanji all of them stay**, 個々に and 邦画 as 殊に, and a longer phrase does as well, ことにする.
- **A drag over exactly the kana** has the words first and the rare word last, こと, に, ことに 殊に. It is the one way left to it, as for 因に.
- **A saved 殊に or 個々に** is marked where the page has the kanji. In kana it was not marked before either.
- **They are no names**: ことに, ここの and なのか are listed as names too, and auto mode took those once the word was gone.

| In the 4,000 sentences                   |      won | lost |
| ---------------------------------------- | -------: | ---: |
| Taps, word mode and auto mode, with ほう | 220, 217 |    0 |
| Words in a drag over the whole sentence  |      193 |    2 |

The 2 are かなり in 今日はかなり, where はか 墓 cuts in, and は in そんなことには, which is には now. With all words of N5 to N1 saved the marks in
those sentences go from 1,220 to 1,269, and only こんにちは, こんばんは, 七日 and 九 are gone. In Bocchan and every 20th line of the books 754 taps change in word
mode. They were read by their groups, and about 25 are no better, as the particle that is free now falls into an older cut: この in ここの, 墓 in 今日はか.

**Seven more are one word only where a clause begins**, that is with no letter in front (`isSeveralWordsHere`):

| word                       | by the index of Tatoeba, where a clause begins | inside one          |
| -------------------------- | ---------------------------------------------- | ------------------- |
| ところが, ところで, すると | the one word in 64 of 65                       | in 7 of 787         |
| それに                     | in 15 of 156                                   | in 1 of 98          |
| そこで                     | in 18 of 95                                    | in none of 90       |
| 時に, ときに               | see below                                      | in 24 of some 1,030 |

- **A pause begins a clause too.** `SENTENCE_START` leaves out 、 and ――, but behind them ところが, ところで and すると are the one word in all 9 places of
  Tatoeba, and the books have 124 more.
- **そこで** is "and so" at the start of a sentence and behind ――, nearly always in the books though not in Tatoeba. Before the particles は, も and の it is
  そこ and で, and so it is behind a comma, by 29 of 50 places read there.
- **それに** is "besides" at the start of a sentence, unless a particle or a verb with に follows, それについて and それに気づく (`TAKES_SORE_NI`). The list was
  made from the 463 such places in the books here, so it was tried on others: 272 places of more Aozora works, by other authors, that
  no version of it was made from. Behind a comma it is それ and に, by 41 of 50 read, but not behind し of a
  finished clause, where 20 of 21 are "besides": 安いし、それにおいしい.

| それに at the start of a sentence, no comma behind | right of 272 unseen |
| -------------------------------------------------- | ------------------: |
| always "besides"                                   |                 199 |
| always それ and に                                 |                  73 |
| the list                                           |                 258 |

A list three times as long found nothing more on 142 others. Tatoeba's index is no judge of this, it has それに疲れているんです as それ and に.

- **時に and ときに** go with ことに: behind は, が, も, で, しかし and そして they are the adverb, 犯罪は時に, 24 of 25 in Tatoeba with 時には. その時に is その時 and に.
- In the 4,000 sentences 79 taps are won and none is lost, 81 and none in auto mode, and 52 words and none in a drag. The marks of saved words are as they
  were. In Bocchan and every 20th line of the books 413 taps change. They were read by their groups, and some 7 are no better, as the free と falls into an older cut, いとこ
  in ひどいところで.

**ほう in kana is 方.** It answered 報, first of four common nouns with the same score. The index has 239 ほう, all are 方, and 216 are answered so now. The others are cut, いほう 違法. This is one word, and no
rule for nouns that sound alike. As a clause of its own it is the cry, 「ほう、そうか」 (`isCry`), 45 times in the books and never 方. ゆきの ほう が and
方（ほう） are none.

**は行 in 私は行かない is no はぎょう.** The rows of the kana table, か行, さ行 and so on, are in the dictionary, and the furigana took the は of any
は行く for one. In Tatoeba and the books 609 lines had it, 3 have it now, before a mark or a ruby. It is no row where the text goes on as 行く, 行う
or a word in kanji does (`NO_KANA_ROW`), but か行から, か行なら, か行変格 and か行以外 are. 設定は行全体に
is a whole line, as another word stands before the は. The tap was right.

**Accepted, by name:**

- 言ったところで "even if" is ところ and で, 11 of 100 behind た. Behind a comma それに and そこで are never "besides" and "and so",
  unless one follows them too: 家が広いから、それにどうせ has それ and に.
- なのか in kana is never 七日, which a text for beginners may have, 来月のなのかに会う. None of the texts here does, and 83 places have な, の and か.
- 今日は～ and 今日は♪ are "today".
- た行って is 行って, also where the row is meant.
- The の of ここの is この, and a な of なのか is な, not だ. Both had 九 and 七日.
- 今日 before a full stop inside a sentence that goes on, 今日は……, keeps こんにち.
- A saved こんにちは is not marked in 「今日は。」 where 「今日は、雨だ」 is on the page too. The page is painted by the text of a run, and both are 今日は.
- A line that ends only by `display: block` on a span is no end to the furigana and the marks, as it is to a tap.

**Rejected:**

- **のうち** 農地, with the others. の and う had 能 instead, and no tap was won.
- **からだ** 体. It is meant in 12 of 98 places.
- **A pause in front of the greeting.** It costs 牛肉のや今日は。, the one greeting in the books without a pause.

### きょうは is きょう and は, and not 教派

A drag shows what the dictionary has for exactly its letters. It does not ask, as a tap does, whether the word at the first letter ends
earlier (きょう and は), nor whether that letter is a particle (が and いい, which a drag has as 外衣). So きょうは was 教派, and a tap on its は
said the same. Twelve more kana are on the list `SEVERAL_WORDS_IN_KANA` since JTN-273, by which the tap, the drag and the marks go. In
Tatoeba and the books they stand 2,394 times, and one is the noun, 多額な手当金をもとでに.

| kana                   | the entry        | places | drags changed | taps with another first answer |
| ---------------------- | ---------------- | -----: | ------------: | -----------------------------: |
| さんが                 | 参賀             |    703 |           697 |                            259 |
| そうで, そうに, そうは | 総出, 僧尼, 争覇 |  1,293 |         1,293 |                            216 |
| するが                 | 駿河             |    121 |           121 |                             33 |
| のみで                 | 飲みで           |     65 |            65 |                             33 |
| かれの, ぼくが         | 枯れ野, 墨画     |    105 |           105 |                            105 |
| もとで, かどで         | 元手, 門出       |     54 |            54 |                             36 |
| きょうは               | 教派             |     34 |            34 |                             34 |
| なげに                 | 投げ荷           |     19 |            19 |                              8 |

- **Six of the さんが** stand in 上さんが, and the count dragged 上さん there.
- **くがい 苦界 is on the list too**, or a drag over ぼくがいる is ぼく, 害 and 流る. The texts have it 12 times, in ぼくがいる, おくがいい and the like, and never as 苦界.
- **Longer drags**, from the word to 3 and 6 letters behind it and from 3 letters before it, change 4,111 times. They are worse at four places, below.
- **The marks of saved words**, with all of N5 to N1 saved, gain 1,256 in those sentences and lose one, なら in 君ならそうはしない. The page is the same.
- **村上さん is no 上さん** "landlady", nor are 井上さん and 父上さん (`isSeveralWordsHere`). Every tap on さん had it, but not before が, where 参賀 was
  in its way. In the books and Tatoeba 上さん stands behind a kanji 15 times and is never the landlady, who is お上さん or 家の上さん.
  The marks do not ask this: a saved 上さん is marked in 村上さん, as before.
- **Accepted:** 内儀さんが帳場 has 参賀帳. The は of 切り揚げそうにしては has にしては. The drags するがためではない, 胡散そうにお庄を and, from inside 父上さん,
  上さんより lose a word. 時々上さんが, with an adverb in kanji before the landlady, loses her; the texts have none.
- **The nouns in kana**, 元手, 門出, 駿河 and 参賀, are the last answer of a drag over exactly their letters, and none of a tap or a longer drag.

**Measured and not built.** A general rule for a word and a particle, for rare nouns, in Tatoeba with its words put in kana: 3,973 places won, 83 lost,
and 発明家 and 郵便屋 too if か and や are particles. A rule for a particle and a word in a drag, がいい 外衣 and はどう 波動: 580 won, 3 lost in Tatoeba.

**田中さんがいる is さん, が and いる, and not 三界** (JTN-275). さんがい stands 38 times in Tatoeba and the books, always behind a name, and い begins
いる, いない, いらっしゃる, いつも, いろいろ, いい or いう. So the letter in front says it, not the verb. さんがい, さんがく and せそう are no nouns behind a
letter, unless it is one of the particles のはがをにもでとへや (`CUT_BEHIND_LETTER`). Shops and names end in や, も, と, で and に too, so behind these
what goes on says it (`SAN_GOES_ON`): パンやさんがいる, but うちにもさんがいがある. The tap, the drag and the marks ask this.

| kana                            | places | drags changed | taps changed |
| ------------------------------- | -----: | ------------: | -----------: |
| さんがい 三界 in お客さんがいる |     38 |            38 |           71 |
| さんがく 山岳 in お父さんがくる |      1 |             1 |            2 |
| せそう 世相 in 幸せそうに       |     48 |            48 |           86 |
| うは 右派 in そうはしない       |      3 |             3 |           11 |

- **No tap in those texts is worse**, and the page is the same. A drag that begins inside 幸せ, せそうだった, has った left over, as a drag over 幸せそうだった had before.
- **うは is refused only before しない and します.** Behind every letter it cost more: ふうはない had 花, and ほうはすき 蓮.
- **Accepted:** 三階 in kana, which those texts never have, stays behind a space, a mark and the particles の, は, が, を and へ. Behind や, も, と, で and に it stays
  only before a particle, です, から and the like: えきのビルにもさんがいあるよ loses it, and さんがくれっしゃ 山岳 there too. Right behind another word it is always
  lost, のぼってさんがいへ. So are 高いさんがく地帯 and 暗いせそう.
- **さんがつ 三月 in お父さんがつくった** asks for both, a letter in front and behind it a form of つくる, つく, つかう, つかれる, つける, つれる and the like. So
  ことしさんがつに, さんがつから and さんがつけっこん stay 三月. Neither stands in those texts, so it was tried on made-up sentences and those of a reviewer only.
  Accepted: right behind a word, with no space, らいねんさんがつきます, さんがつくじら and さんがつかいた lose 三月. Not on the list, and 三月 as before: つよい,
  つめたい, つまらない, つかむ, つむ, つとめる, つぎに and others in お父さんがつよい.
- **Still wrong:** そうはさせずに 送配, one place. It stands where a clause begins, so no letter in front tells. ねこさん 古参 and りょこうはしない 硬派
  are cuts of the same kind and are not on the list.

**いるから is いる and から, and not 海豚** (JTN-278). In Tatoeba and the books いるか stands 666 times in kana and is a dolphin 6 times (`isDolphin`).

| いるか                                     | places | tap on い is 海豚, before | now | drag is 海豚, before | now |
| ------------------------------------------ | -----: | ------------------------: | --: | -------------------: | --: |
| behind て or で, 知っているか              |    557 |                         3 |   0 |                  557 |   0 |
| the verb elsewhere, がいるから, 弟はいるか |    103 |                        96 |   0 |                  103 |   0 |
| 海豚, 「いるかの, そのいるかの             |      6 |                         6 |   6 |                    6 |   6 |

- **It is the dolphin** before の, は, を, が, に, で, だ, も and と泳ぐ or と遊ぶ, not かのように, かもしれない and かもね. Where a clause begins, or behind a space, also before
  お, a kanji, や, へ, と, さん, くん, たち and ショー, or alone: 「いるか」, いるかさん. Else it is the verb.
- **Behind て and が it is the verb**, and so it is with a question word in the clause: 何人いるかを数える. いつか, 誰か and どうぶつ ask nothing, and 何頭のいるかが is the
  dolphin. Behind も it is the dolphin before が and を only, ぼくもいるかがすき.
- **Behind に and で** it is the dolphin before がいる, が泳ぐ, が見える, がはねる, を見る, にあう, と遊ぶ and の: 海にいるかがいる, 水族館でいるかを見た. んで and いで are of a verb,
  飲んでいるかを見る. The texts have none of these, a reviewer's sentences and ours do.
- **The marks** take いるか and いるから as one piece and split it then (`lengthsOfIruKa`), or 人がいるか is cut into がい 害 and るか. With all of N5 to N1 saved
  they change in 69 of 663 sentences, all for the better, いる and から for いるか and ら.
- **Accepted:** 家にいるかを見に行く, where it is asked whether somebody is in, has the dolphin. The dolphin is lost in すいぞくかんでいるかをみた and どうぶつえんでいるかを in kana,
  いるかってかしこい, はねるいるか。, いるかいるよ, そのいるか、 and あのいるかも、, as も before a mark or before ね, よ, な and わ is of いるかも "may be there". A drag over
  いるか of いつかいるかとおよぎたい has 蛙.

### な of 静かな is だ, もの is 物, and 行かねば is 行く

2026-12-31, JTN-287, for a tap in both modes and for a drag. ～ねば for the furigana too.

- **な is a form of だ** (`naOfAdjective`), and "don't" stands second. It was first everywhere. The word in front says it, uninflected: an adjectival noun as its first entry, 静か,
  そう as in 面白そうな where the clause goes on, a noun before の, ん, a kanji or katakana, 予定なの and 小型な日本, and a pronoun before の and ん. Behind a verb, い and だ the
  particle stays, 行くな, 心配するな, 暑いな, and so it does in 今度話そうな。. About one な in ten changes, 469 of 5,000 in Tatoeba and the books, and all but a few read are right.
- **もの is 物 first.** Tatoeba's index has 物 for もの in kana 2,411 times, 者 51 times and the particle never. 5,309 of 9,449 taps change.
- **At the end of a clause もの is the particle** behind だ, です, ます and ちゃう, and before ね but in 私のものね, 若いんだもの。 and 困ったものね。 (`isReasonMono`). 物 is second then. Not behind any
  verb: there it is mostly 物, 真実はいつか現れるもの。, and 読んだもの。 is no んだ.
- **～ねば is the ～なければ of literary prose**, a guess like ～ぬ, for each row of verbs, する and ichidan. Of 531 places in Tatoeba and the books 253 pages change, 行 い for ぎょう, 書 か for
  ふみ and 尽 つ for ことごと, and a tap has 行かねば for 行 and か. ね of 行かねばならない begins that phrase, as in なければならない, but behind a longer verb or phrase, 取り戻さねばならない,
  ね and ば are of the verb and only ならない is left, in 148 of 898 taps.

**Accepted:** もの。 at the end of a clause behind a plain verb, かった or だった is 物 where the particle is meant, some 15 of 56 in Tatoeba, 馬車馬のように働いたもの。. 気をくばらねばならぬし has 主
on し, one place. さきにせねば and げんきにせねば, in kana, have 気にする from き on. A command before a kanji, もう帰りな兄ちゃん, and 皆な in old books, みんな, have だ. **Not here:** 変なやつ is still 納屋, a cut, 話してな and 食べなよ have "don't", もん is no particle, and
～ざる is not known.

### An everyday word in kana, and what it means there

2026-12-31, JTN-289. A tap on つく answered 吐く "to vomit", とる 摂る, くれ in してくれ 暮れ, あり in 息子があり 蟻 and なんて in 泣くなんて 何て. Where words are spelled the same in kana
the dictionary's marks and the JLPT level choose, and for these they choose wrong or toss a coin. JTN-285 had put it at about 5 in 1,000 taps, and 2 more where a noun stands for the form
of a verb.

**Counted first** on all 152,364 sentences of Tatoeba's index: another word of the same kana is first for 7.1 of 1,000 letters, 1.5 of them もの, since mended by JTN-287. A few words make up most
of it, so `meant-in-kana.ts` has a closed list and no frequencies: 16 words by their dictionary form (`WORDS`), 16 forms whose word was not on the card at all or behind a noun (`FORMS`), and
for some of them what stands in front or behind. Each stands there about 5 times or more. The word that was first is second.

How many choices to make was tried by choosing on one half of the sentences and counting on the other, without もの:

| choices                                      | number | won per 1,000 | lost |
| -------------------------------------------- | -----: | ------------: | ---: |
| one for each dictionary form                 |     25 |          1.61 | 0.42 |
| also one for each form as written            |     58 |          2.99 | 0.49 |
| also by what stands in front                 |     76 |          3.26 | 0.34 |
| the same for everything that ever stood once |    361 |          3.82 | 0.47 |

**Rejected: the 361**, which win 0.56 more, lose 0.13 more and cannot be read by anyone; and the 76 as the count gives them. The index means some words otherwise than books do, and it writes
in kanji what is written in kanji. So the list was written by hand from these, and what did not hold in the books or in new sentences went again: きく behind が, おさえる, そう, もと, もん, ためる, すます,
しめる, そうそう and かく.

The list as it is, on the index and against the version without it: 2.16 of 1,000 letters are won, 0.03 are lost and at 0.06 one wrong word follows another.

| kana                                                   | first now                | places | won | lost | neither |
| ------------------------------------------------------ | ------------------------ | -----: | --: | ---: | ------: |
| なんて                                                 | the particle, 何て       |    608 | 408 |   12 |       0 |
| くれ                                                   | くれる                   |    366 | 340 |    0 |       1 |
| うち                                                   | 内, 家                   |    355 | 225 |    0 |       0 |
| とる, とり                                             | 取る, 摂る               |    379 | 214 |   13 |       9 |
| し                                                     | する                     |  1,903 | 184 |    1 |       0 |
| でない, でなかった                                     | で無い                   |    196 | 167 |    0 |       0 |
| つく                                                   | 着く, 付く and more      |    224 | 130 |    1 |      29 |
| いつか                                                 | 何時か                   |     93 |  91 |    0 |       0 |
| あり, なく, なり                                       | ある, ない, なる         |    315 | 148 |    1 |       3 |
| おり, いただき, しまい, おけ, やり                     | the verb                 |    298 |  95 |    0 |       0 |
| がち, かも, よき                                       | 勝ち, the particle, 良き |    111 |  67 |    1 |       4 |
| すいません, きています                                 | itself, 来る             |     56 |  54 |    0 |       1 |
| ひく, うたう, むく, かむ, たつ, おごる, わずらう, いや | below                    |    323 | 113 |    2 |      10 |

**In the books** 97 of 2,000 random places of these words changed and were read: 90 better, 7 neither, such as 冠《かむ》って and いつかな, and none worse.
Of 337 sentences by a reader who had not seen the list, modern ones and lines as in older books, 70 are better and 4 worse, below.
Of the 136 taps that JTN-285 had found in these two groups 50 are right now, 2 before. The others are mostly a word that no neighbour gives away, 会う, 要る, 或る, or rare in kana.

**Accepted, by name:**

- **うたう** is 歌う also where it is 謳う: 効果をうたう and 平和がうたわれる. Behind と it stays 謳う, 天才とうたわれる.
- **おごる** is 奢る also in おごらず、謙虚に, 驕る. Behind に and before こと it stays 驕る.
- **いつか** is 何時か also in 来月のいつか, where the fifth is meant. Only right behind 月 it is 五日.
- **なんて** is the particle but where a clause begins, and before 言う behind で, に and を. 何て is lost in その人なんて言ってた. In most of the 12 places that the index calls lost,
  彼無しで生きていくなんて私には, the particle is right.
- **とる** is 取る also for photographs, 撮る, and measures, 採る. 摂る is left for meals, sleep and the like right in front, and lost in 朝食に何をとりますか and お昼をとった.
- **つく** is 着く behind に, also where something sticks, 顔についた, and 付く behind が but for lights.
- **ひく** is 弾く behind an instrument and 轢く behind a vehicle, else 引く, also in 小麦をひいて, 挽く, and 犬をひいたのは彼の車. The passive ひかれる stays 惹かれる.
- **いやな** is 嫌 also in いやなるほど and いやなかなか, where 否 was right: once in all the texts, against 122 times いやな.
- **What a second reading found, and is as before**: どうもすいません has 吸う, 理由もなくのぞいた 泣く, こちらをむく 剥く, 皆さんのうち、 家, 日がたつにつれて 立つ, 鼻先をかまれた 擤む, 友達とうたった 謳う and
  私がおごることにした 驕る. 利息のつく and 効果ありと too, 買い物し、 and
  そうなり、 have the particle, もう子どもでない 出る, and ドアをおさえて has 抑える first. ごめんね、なんて言わないで has 何て. The list was frozen by then, so that it is not fitted to its judge.

**Left:** ある for 或る, いる for 要る, あった for 会った, 易しい for 優しい, かかる for 罹る and one-off words. Nothing beside them tells which.

**In the other modes** the same: word mode 2.16 won and 0.03 lost, a drag over just the word 2.08 and 0.04. `yarn check:tap-consistency` in four parts of Bocchan gives the same pairs as
before, 98.2 to 99.5 %, and `yarn sweep:render` no change on 99 chunks, as Bocchan has no markup.

**The furigana sees past markup what stands behind a word.** 申請書く<em>ださい</em> had 申請 and 書く, as the check of a verb of one kana (`BEHIND_PLAIN_FORM`) saw the end of the text at the tag. The
checks have the rest of the line now. The word that cuts still may not go on over markup. But a verb may, 今 and 生き in 今生き<b>て</b>いれば and not 今生 (`GOES_ON_BEHIND_MARKUP`).
Accepted: 今生き<b>る</b>人 has 今生, as る does not tell it from 番長い<b>る</b>. No such place was found in 229 sentences.

**Cost.** `lookup.ts` is 4.9 kB longer minified, 2.2 kB zipped, 4.1 of it the list. No query more: 138.1 for a tap in automatic mode before
and after, 76.4 in word mode. 400 taps, both versions turn about, on a busy machine: 20.0 ms on average, 19.6 before, and in word mode 11.7, 11.3 before. At the listed words 21.9, 21.1
before, and 14.1, 14.3 before.

### A tap has the word first that the furigana reads

2026-12-31, JTN-289. Over 下手 stood へた, and a tap on it began with したて; so with 通り どおり, 一行 いちぎょう, 出来 しゅったい, 仮名 かめい and 刻々 ギザギザ. Two common nouns of one spelling and one score
stood in the order of the dictionary. The tap asks `nounReadingUsage` now, by which the furigana chooses, so there is no list of readings beside it. What was first is second. With する behind it,
心中する, with a digit, １行, and behind a number the order stays: 五十人前 is にんまえ, though the page has ひとまえ. And 通り and 振り are no counters where no number is in them.

Of the 1,035 compounds that two entries share, one of them common, the first word of a tap had the reading on the page in 1,006, and has it in 1,027. The other eight are the seven below and
番目, つがいめ for ばんめ. Automatic and word mode are the same, and it does not matter which levels are shown or whether names are. 21 spellings change. A drag also has 差し before 尺 for 差し and 指し, and たて
before だて for 立て.

**A list is needed for seven that do not follow** (`KEEPS_ORDER`), without readings: 故郷, 寒気, 何分, 何方, 相対, 市場 and 一一. The page has to show one reading, and often either is right. Nothing in the
evidence tells them from those that win: 市場, 寒気 and 何分 are one JLPT level apart, as 一行 and 出来 are. In Tatoeba's index 故郷 would win 3 places and lose 62 and 寒気 win 1 and lose 10. In a sample from
the books 市場 was mostly いちば, 何分 なにぶん in 5 of 6, and 何方 and 相対 were worse too. 一一 is eleven there in every one of 142 places, 一一八, and never 一々.

**Counted** on Tatoeba's index, in 1,000 letters: 0.31 won and 0.02 lost in automatic and word mode, 0.41 and 0.02 for a drag over just the word.

| spelling                           | won | lost |
| ---------------------------------- | --: | ---: |
| 通り                               | 300 |   12 |
| 一行                               |  44 |    0 |
| 下手                               |  29 |    0 |
| 出来                               |   7 |    1 |
| 大家                               |   6 |    2 |
| 人前                               |   6 |    0 |
| 直に                               |   5 |    1 |
| 切れ                               |   5 |    0 |
| 振り                               |   0 |    2 |
| 守り, 心中, 刻々, 仮名, 細々, 如何 |   6 |    2 |

**In the books** about 620 of 3,000 random places of these words change. 80 were read: 66 better, 7 worse and 7 neither, such as 如何《いか》にも. Six of the worse are どおり and one is 椿事出来. The old first
word is second in all of them. 振り came later, from the review: of 40 places 28 are ふり, mostly of 振る, 振りむく, and 12 are ぶり.

**Lost, by name**, and on the page as well:

- **どおり and ぶり behind a noun**, 時刻通り and 混雑振り, were lost. Mended by JTN-301, see "通り is どおり and 振り ぶり behind a noun".
- **一行 for a line**: 一行も書けない, 一行目 and 一行おきに are いっこう. The index has that reading for its three lines too, so of the 44 won 41 are.
- **大家** たいか for a landlord, **直に** じきに for じかに, **重版出来**, **如何ですか** いかが where どう is meant, 心中 しんちゅう for しんじゅう in 曽根崎には心中が多い, 心中事件
  and 心中の相手, 仮名 かな in 仮名の少年, and 守り まもり in 子供の守りをする.

**Cost**: no query more, 138.1 for a tap in automatic mode and 76.4 in word mode, and the same time, 5.9 ms on average and 6.0 before.

### 通り is どおり and 振り ぶり behind a noun

2026-12-31, JTN-301. 時刻通り, 銀座通り and 混雑振り had とおり and ふり, on the page and first on a tap, where the dictionary has no such word. 予定通り, 文字通り and 仕事振り are words of their own and were right.

**Counted by reading what stands in front**, in all of Tatoeba and the books. The index of Tatoeba is no judge here: it has どおり for one 時刻通り and とおり for the next. 通り stands alone 683 times. Behind a
kanji that is no number it is どおり in all but three places, 昨日通りで twice and 今朝通りで, whatever the word: 昔, 旧, 例年 and 元々 as well as 銀座, 希望 and 片町, which is in no dictionary. The same behind katakana.
Behind kana it is とおり, 言った通り and 次の通り, but for 見かけ, 言いつけ, 云い付け and 筋書き. 振り stands alone 86 times, most of them a form of 振る.

So the rule asks no dictionary (`readingBehindNoun`), and the furigana, a tap and a drag ask the same:

- **通り is どおり** behind a kanji, but not a number or 全, nor 今, a day or its time, 毎日 and 今朝, and behind katakana, a noun in り, み, き or け as 段取り, 見かけ, 言いつけ and 決まり. It stays とおり in a form
  of 通る, 審査通りやすい and 通りそう, and as the street behind other times and adverbs, 先週通りで, 突然通りに出た and 突然通りへ飛び出した.
- **振り is ぶり** behind a length of time, 半年振り and 久振り. Behind two kanji or a stem, 混雑振り, 語り振り and はたらき振り, only if a particle follows, as しっかり振り、 and 塩胡椒振り、 are 振る. What is swung or
  given mostly stays ふり, 首振り, バット振り, 竹刀振り and 番号振り.

100 places of 通り change in the texts and 12 of 振り. All were read and all are right now, but the rule was made from them. So a second reader wrote 277 lines before seeing it, with every use of the two words
they could think of: 94 change, 92 of them rightly, and two not as they had it, 商店街通りを抜けた and 本日通り初め. Their first list also showed that 振り before a pause and バット振り must not change, and more forms of 通る. とおり and ふり are second on the card.

**Accepted, by name**, wrong now and right before. None of them is in the texts:

- 通る or 振る with its particle dropped before a pause, は or を: 一次審査通り、次は面接, 審査通りはした and 塩を半分振り、裏返す, where 分 looks like minutes.
- The street behind a time that is not on the list, 日曜日通りで, 当日通りは and 皆通りに, before は, 夕方通りは, or before へ and another verb than 出る and 飛ぶ, 先週通りへ行った. So is 路地を抜け通りに出た.
- What is swung, given or danced and is not on the list: 役割振りを, 前後振りで, 筋力振りの, 右腕振り and 本番振りが.

**Left:** 食べ振り, 慌て振り, 舞い振り and スター振り are ふり, 教え通り, 仰せ通り and 見積もり通り とおり, as in 昨日通りの手順 and 先週通りで.

### 来る is read as the form on the page

The reading over a verb was the one of its dictionary form. 来る changes the reading of its kanji as
it inflects, so 来た and 来ない had く, and 持って来た もってく.

`readingOfKuru` reads the form out of the deinflection rules. They hold the kana forms too, so it
tries the ending behind き, こ and く and takes the one that comes back to くる as that verb: きた
does, こた does not. There is no second table. Of 330 endings that the rules know, up to two in a
row, none fits two of them. Two are handled besides: ～ちゃう and ～とく, by the て form they
stand for, and 来れない, as 来られない without its ら.

来る in the reading pickers, taps and saved words is as it was. 出来る is でき throughout and is not
this verb.

**Not mended:** what the rules do not know as a form of 来る. See "Forms of 来る", which has added some.

### Both together, measured

|                                                   | before         | after  |
| ------------------------------------------------- | -------------- | ------ |
| Tatoeba, 2,000 sentences, furigana right, by word | 6,309 of 6,595 | 6,397  |
| of it 彼の                                        | 0 of 62        | 62     |
| of it forms of 来る                               | 12 of 32       | 32     |
| the same, 33,484 taps, right entry first          | 25,143         | 25,239 |
| the 98 sentences with 彼の人 and its like, 何時か | 198 of 381     | 342    |
| the same, 1,542 taps                              | 964            | 1,100  |

| population                                         | size   | changed |
| -------------------------------------------------- | ------ | ------- |
| surfaces of `test/corpus/bocchan.txt`              | 67,299 | 28      |
| furigana on its pages                              | 7,783  | 99      |
| its taps, word mode, auto mode                     | 37,411 | 42      |
| furigana on 400,000 characters of the Aozora works | 78,155 | 686     |

Every distinct change was read. In the Tatoeba sentences 88 words are right that were not and none
is lost, and 103 taps change, none from right to wrong. None is lost in the 98 sentences either.
They have rows of their own because the sample has none of them.

On Bocchan's pages 81 changes are forms of 来る, all right now, and 18 are a word and a particle:
誰が, 何の, 下に and 随意に right, and 外に the four above. A tap with no refused spelling in its window
cannot change, so the 1,409 that have one were compared, and 4,700 in a row as a check on that. `yarn check:tap-consistency`: 98.2% of
11,366, 111 pairs, unchanged. `yarn sweep:render`: 64 of 100 chunks changed, by the readings above.

### ～たい, ～ませんでした, ～ましょう, ～ながら: the endings the table lacked

Taken 2026-12-28. Dictionary search reuses this table, and its measurement found
forms missing from both. Measured on the shipping tap before anything was
written:

| page               | a tap gave                          | now                             |
| ------------------ | ----------------------------------- | ------------------------------- |
| 飲みたい           | 飲む on 飲み, 対 on たい            | 飲む on every character         |
| 行きたい           | the noun 行き, 対 on たい           | 行く on every character         |
| 飲みませんでした   | 飲む on 飲みません, 出 on でした    | 飲む on every character         |
| 食べながら         | 食べる on 食べ, 乍ら on ながら      | 食べる on every character       |
| いらっしゃいました | いらっしゃい, then 射る on いました | いらっしゃる on every character |

So the first half of a verb mostly resolved already, and the second half answered
with something unrelated. Generating 7,706 conjugations of 65 common words of
every class gave the size of it: **～たい existed only for ichidan verbs**, and
nothing at all undid ～たくなかった, ～たくて, ～たければ, ～ましょう, ～ながら,
～なきゃ, ～かったら, ～かったり, the い of くださいます and いらっしゃいます, or the
short causative passive 歌わされる.

**Bocchan alone cannot measure this.** It holds no ～ませんでした and no
いらっしゃいました. Tatoeba's 249,030 Japanese sentences hold ～たい on a godan verb in
3,096, ～ましょう in 1,170, ～ながら in 730 and ～ませんでした in 510. The first guard
below came from the corpus and every other one from those sentences:

- **`TAI`, a type bit.** 尋ねた**くらい** read as 尋ねたく, 一つでたくさん as 出たく.
  For ichidan verbs, する, 来る and す-verbs the stem plus た is also the past tense, so
  the bare ～たく is refused and only ～たくない, ～たくて and the rest get through.
- **A kana り is refused the bare ～たく too.** より**たくさん** answered 依る and
  あまりたくさん 余る. So are 降, 下, 足 and 借, whose た is an ichidan past: 降りた + くせに.
- **Ichidan first, except き.** 降りたい ties 降りる with 降る, both common, and the first
  rule wins. With the godan rows on top the tap answered 下る and the furigana wrote ふ.
  No common pair spelled with a kanji meets on き, and in kana いきたい and おきましょう are
  行く and 置く, so that row goes ahead. 尽 is refused there, or 尽きたい prints ことごと.
- **みたい only after a kanji or し**, and not after 生. 子ども**みたい** answered 揉む,
  ジュースみたい 済む, 高校生みたい 生む.
- **A stem that is only a particle or an adverb is no stem.** 何**も**しませんでした
  answered 燃やす, 人**は**いませんでした 這う, だ**から**したくない 枯らす, 友達**と**いたい
  問う, いかが**いたしましょう** 科学. `stem` on a rule tests everything in front of the
  ending, where it used to see one character, because から and もう need two. In
  kana this also refuses だしましょう as 出す and かいましょう as 買う, which Tatoeba never has.
- **はり, なり, きり and つまり are refused there too** (2026-12-28), being the ends of
  やはり, かなり and それきり, and an adverb. やはりしませんでした answered 張る from は onward,
  かなり 成る, それきり 斬る, and つまり itself 詰まる. None of the four is a する-noun in
  JMdict. 張りしましょう in kanji, and はりませんでした, はりたい and はりました, answer 張る
  as before.
- **～なきゃ takes the same list**, where it had refused only で: 何**か**しなきゃ answered 科する,
  何**も**しなきゃ 模する and や**は**りしなきゃ 張る. Of the 68 passages with しなきゃ in Tatoeba and
  the prose, one changes, どうしてこうしなきゃ, whose こう goes from 稿 to てく, both wrong.
- **～ながら, ～ましょう, ～なきゃ, ～かったら and the short causative passive are
  guesses**, so いながら keeps 居ながら, and 知らされる and 遣わされる keep 知らす and
  遣わす rather than 知る and 使う. A guess only yields to a literal as long as itself,
  which is why the stems above need refusing by name.
- **～ませんでした is not a guess**, because すみませんでした, 申し訳ありませんでした
  and なければなりませんでした are set phrases in ～ません. That took 38 sentences from
  a fragment to the phrase.

Measured over the whole of Bocchan, 37,411 taps, every changed line read:

- **Word mode: 248 taps change**, 78 distinct. None newly answers and none loses its
  answer. All 248 are the word on the page, where the tap had a fragment (商 on ましょう,
  茣蓙 on ございません, 遺体 on もらいたい), except く of 考えながら**く**ると, wrong before and
  after.
- **Auto mode: the same 248**, with that く answering the name くると.
- **`yarn check:tap-consistency`: 98.1% / 118 pairs, unchanged.**
- **`yarn sweep:furigana`: 28 of 67,299 surfaces gain a reading**, all correct (云いながら
  い, 握りたくない にぎ). None is lost and none reads differently. `yarn sweep:render` is
  identical, because a shorter surface already carried each of those readings.
- **Counters: none of the 2,728 forms ends in one of these endings.**
- **`yarn why:highlight` against the proxy list:** 4,419 spans become 4,411. Gone are 沖
  inside おきましょう, 行/ぎょう inside 行きたく and 射る inside ございません, which was
  fixture case 36. One new wrong box: a bookmarked 射る on the いながら of 漾いながら,
  because no dictionary has 漾う.

Over 2,500 Tatoeba sentences picked for holding one of these endings, 4,401 of 42,534
taps change. 12 go from no answer to one and none the other way.

**The entries that already end this way are safe.** All dictionary spellings up to
12 characters with one of these endings, tapped at the first, second and last
character: 12 of 5,314 taps change and none loses its own entry.

**Accepted regressions:**

- **行けませんでした answers 行けません**, "must not", where it answered 行く (5
  sentences in Tatoeba, against the 38 above). 行けません on its own already does.
- **飲みたくてたまらない** loses its た to 飲みたくてた, a casual ～ていた. 寒くてたまらない
  already does the same.
- **やりたくなる and くぐりたくなった stay split**, as they were, the price of
  よりたくさん: 7 Tatoeba sentences against 27.
- **高かったらしい loses らしい** to 高かったら, "if it were expensive" (8 Tatoeba
  sentences against 334 with ～かったら). 食べたらしい already does the same.
- **残りたくさん answers 残る**, and 飽きたくらい can answer 飽く: a kanji stem keeps the
  bare ～たく, for 帰りたくなる and 行きたくなる.
- **早くおきたい answers 置く** in kana, and 長くいきたい 行く, the price of ～ておきたい and
  ～ていきたい.
- **バスケしたくない and カラオケしましょう answer 消す.** バスケ is only a noun in
  JMdict, so ケ + したくない is the longest thing the table can build.
- **A kana verb can lose to a shorter one inside it**: うめきながら answers めきながら on
  め and き. This is the open kana-run junk, on a new ending.
- **A noun whose last kanji is also a む-verb**: 音楽みたい answers 楽む, 番組みたい
  組む, 努力みたい 力む. 497 of 31,886 common noun spellings can do it and, outside 生,
  Tatoeba has none; the 192 other sentences of that shape are 飲みたい, 住みたい and
  their kind. Only the text in front of the span could tell, which the table does
  not see.
- **An adverb in り can still be cut in half by a verb its tail spells**:
  うわさどおり + しましょう answers 織る, いつもより + しながら 依る. Tapping the 488 kana adverbs
  in り before しませんでした, したい, したくない, しましょう and しながら, 202 answered another
  word from inside themselves, against 2 before these rules. Refusing はり, なり, きり
  and つまり leaves 173. It changes 807 taps: 523 return to what they answered before
  these rules, 264 now answer する, and the 20 on ひとしきり go from 斬る to 仕切る. No
  sentence in Tatoeba, nor in 3.3 million characters of other prose, has any of the
  four in front of one of these endings, so the other tails are left alone. Nor has
  Bocchan: word mode, auto mode, `yarn sweep:furigana`, `yarn why:highlight` and
  `yarn check:tap-consistency` are all identical with and without the refusal.
- **A kana はり or きり after a noun no longer reaches its verb**: おはりしましょう,
  シールはりしましょう and 切手をおはりしませんでした answered 張る and now 梁 or お針, 爪きりしましょう
  桐 where it had 斬る. That is what they answered before these rules, and none of these
  shapes is in Tatoeba or the prose. Dictionary search finds nothing for a bare
  はりしませんでした, where it found 張る; はりませんでした and はりたい still do.
- **やはりしなかったら still answers 張る on its last character**, as does ～たり. The rest of the
  form resolves, and its rule sees しなかった rather than the stem.

**Rejected: ～そう on a verb** (勤まりそう, 続きそう). It moves 43 taps in Bocchan, and
the ones on そう get worse: そうもない, そうにない and そうだ are entries, and 切れそう +
もない leaves も answering 喪. A tap on the verb already reaches it.

**Left out, still:** ～なくちゃ, ～ん (until JTN-297) and ～ざる, for the reason given under the
～ぬ rules. ～すぎる, ～やすい, ～にくい, ～つつ, ～たがる, ～始める, ～ないで, ～てしまう
and ～てみる are second words with entries of their own, and both halves resolve.
～まして and ～ましたら work on godan verbs only; Bocchan has them on no other class.
The prohibitive ～な is a sentence particle everywhere else.

### A special reading is one that cannot be split among the kanji

"Special readings" in the settings of a book went by JMdict's tags `ateji`, `gikun`, `iK` and `ik` on
any spelling or reading of the entry. So 自転車 was special, as じでんしゃ is listed as irregular, and
部屋, 一人 and 友達 were not. Now `classifyReaderReadingPattern()` decides, which gave the rows under
"Advanced furigana" already. It had taken every voiced on-reading for irregular (心配, 先方), and
受付, 切手, 物語 and 時々 too, so these are split now. The tags are not read any more.

Of the 122 spellings in the official table of special readings (常用漢字表, 付表) 101 cannot be split.
The other 21 seem to be regular, as 人 has り from 一人 itself, and are listed in the code.

**Measured** with dictionary v33. Of 18,077 words with a level 599 are special, where 469 were: 404 came
and 274 went. In Bocchan, with every level on, "Special readings" shows 278 words where it showed 208.
Gone are 大, 婆さん, 面倒, 座敷 and 馬鹿, new are 一人 (26), 部屋 (22), 二人, 大人 and 田舎者. "Mostly
onyomi" has 185 more and loses none, 人間, 心配 and 立派. "Mostly kunyomi" has 186 more and loses 42,
"Mixed on/kun" 51 and 3, all of them special now. With every rule on, all 100 pages are the same, and so are the
5,560 resolved surfaces but for their pattern. The order of the words of a lone kanji asks the same function:
of 991 kanji with several words 41 have another pattern for one, and none of 988 taps on them changed.

**Kept as it was:** which saved words are painted where a page has them in kana. せいぜい and だんだん would
have been lost with their 々, and さんぽ and えんぴつ with their voiced sound, so that question is asked with
`isPlain`. 上手 is found in kana now, and words with a long vowel in katakana are not, 段ボール.

**What a reader of today's books will notice:** 日本 is special, with 日本人, 日本語 and twenty more, as no reading of
日 is に. So is 天皇 (てんのう).

**Accepted:** a word written with a digit is not judged, １人 and ２０日, as before, though 一人 and 二十日 are
special. A few old spellings with short okurigana count as special, 疑ぐる and 断わる. 薔薇 is not
special, as the dictionary lists ばら for its first kanji.

## Open

### Kana-run junk in tap lookup

The disagreements left after the okurigana rule above are overlaps where
_neither_ side starts on a kanji's okurigana and both are ordinary kana:
おやじ/じが, ぐらい/いか, つば/ばかり, そうもない/いと. The junk span straddles a
boundary between two real words and wins on length alone, and with no kanji
anywhere near it there is nothing local to say so — JMdict tags the right side
`prt` often enough to be suggestive but not reliably. Ruling these out needs part-of-speech and
connection costs across the whole line, i.e. an analyzer. Leaving the last 2.1%.
Since then the ones where a particle is left behind the cut word are mended, see "A tap does not
answer with the end of the word before it". Most of the rest is mended without an analyzer, see "An answer that is
cut out of the words of the page is refused".

## Not a bug

- **たまらず gives 溜まる, not 堪る.** The ～ず rule fires correctly and reaches
  たまる; the ranking then picks 溜まる ("to collect"), which is marked common,
  over 堪る ("to endure"), which is not. 溜まらず is ordinary Japanese too, so
  nothing in the span separates them — the only signal is commonness, and
  preferring the common word is right far more often than it is wrong here.
  Written 堪らず it resolves correctly. Left alone deliberately.

- **教れた** is not a Japanese conjugation, so the lookup has nothing to find and
  falls back to 教/きょう. The reader provably does not drop characters: applying
  furigana to 1266 sentences of the corpus changed the visible text zero times.
  The book's text really reads 教れた.
