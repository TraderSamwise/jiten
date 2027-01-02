# Third-Party Notices

Jiten is built on open Japanese-language data and a few third-party assets. Jiten's own
source code is licensed under AGPL-3.0 (see [LICENSE](LICENSE)), but the data and assets
below retain **their own licenses**, and those licenses require the attribution reproduced
here.

Most of these datasets are **not committed to this repository** — they are downloaded from
their upstream sources by the build scripts in `scripts/` and compiled into the SQLite
databases the app ships. This notice therefore also applies to any distribution of those
built databases (e.g. the `jiten-data` release artifacts).

---

## Dictionary data — JMdict, JMnedict, KANJIDIC2, KRADFILE

© Electronic Dictionary Research and Development Group (EDRDG).

The Japanese–English dictionary (JMdict), proper-name dictionary (JMnedict), kanji
dictionary (KANJIDIC2), and radical decomposition data (KRADFILE) are the property of the
EDRDG and are used in conformance with the group's licence.

- Licence: **Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)**
- <https://www.edrdg.org/edrdg/licence.html>
- <https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project>

The JSON conversion is sourced via **jmdict-simplified**
(<https://github.com/scriptin/jmdict-simplified>), which redistributes the EDRDG data under
CC BY-SA and its own code under Apache-2.0.

## Kanji stroke order — KanjiVG

KanjiVG is copyright © 2009-2026 Ulrich Apel.

- Licence: **Creative Commons Attribution-ShareAlike 3.0 (CC BY-SA 3.0)**
- <https://kanjivg.tagaini.net/>
- <https://github.com/KanjiVG/kanjivg>

## Glyph origins — English Wiktionary

Each kanji's "Glyph origin" — where the character came from, as against a mnemonic invented
for it — is extracted from the English Wiktionary by `scripts/kanji/fetch-glyph-origin.ts`
and rendered to plain prose. The text is Wiktionary's, abridged.

The counters of some nouns in `data/noun-counters.csv` are also from there, from the mark `count=` of the nouns.

- Licence: **Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)**
- <https://en.wiktionary.org/>
- <https://creativecommons.org/licenses/by-sa/4.0/>

## Counters of nouns — Japanese Wikipedia

`data/noun-counters.csv`, and with it the table `noun_counters` of the dictionary, says which counters go with which
nouns. The pairs with the source `wikipedia` are in the list of the article 助数詞 of the **Japanese Wikipedia**, by its
[authors](https://ja.wikipedia.org/w/index.php?title=%E5%8A%A9%E6%95%B0%E8%A9%9E&action=history). They were chosen from
it, put in order and joined with others: see [data/README.md](data/README.md#counters-of-nouns-noun-counterscsv). The
file is released under the same licence.

- Licence: **Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)**
- <https://ja.wikipedia.org/wiki/%E5%8A%A9%E6%95%B0%E8%A9%9E>
- <https://creativecommons.org/licenses/by-sa/4.0/>

## Pitch-accent data — Kanjium

The pitch accent notation was provided by Uros O. through the free database **Kanjium**
(`mifunetoshiro/kanjium`).

- Licence: **Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)**
- <https://github.com/mifunetoshiro/kanjium>

## English synonyms — WordNet

Keyword synonyms are derived from Princeton University's **WordNet**.

> This software and database is being provided to you, the LICENSEE, by
> Princeton University under the following license. By obtaining, using
> and/or copying this software and database, you agree that you have
> read, understood, and will comply with these terms and conditions.:
>
> Permission to use, copy, modify and distribute this software and
> database and its documentation for any purpose and without fee or
> royalty is hereby granted, provided that you agree to comply with
> the following copyright notice and statements, including the disclaimer,
> and that the same appear on ALL copies of the software, database and
> documentation, including modifications that you make for internal
> use or for distribution.
>
> WordNet 3.1 Copyright 2011 by Princeton University. All rights reserved.
>
> THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" AND PRINCETON
> UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR
> IMPLIED. BY WAY OF EXAMPLE, BUT NOT LIMITATION, PRINCETON
> UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES OF MERCHANT-
> ABILITY OR FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE
> OF THE LICENSED SOFTWARE, DATABASE OR DOCUMENTATION WILL NOT
> INFRINGE ANY THIRD PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR
> OTHER RIGHTS.
>
> The name of Princeton University or Princeton may not be used in
> advertising or publicity pertaining to distribution of the software
> and/or database. Title to copyright in this software, database and
> any associated documentation shall at all times remain with
> Princeton University and LICENSEE agrees to preserve same.

- <https://wordnet.princeton.edu/>

## JLPT vocabulary classification

The bundled JLPT word-level classification (`data/jlpt-words.csv`) is a derived work — see
[`data/README.md`](data/README.md) for the full methodology — combining:

- **Jonathan Waller's JLPT vocabulary lists**, sourced via
  [`mjuhanne/yomichan-jlpt-vocab`](https://github.com/mjuhanne/yomichan-jlpt-vocab)
- **JPDB frequency data** via [`MarvNC/jpdb-freq-list`](https://github.com/MarvNC/jpdb-freq-list)
- JMdict frequency tags (EDRDG, above)

The resulting derived list is released under **CC BY-SA 4.0**.

## Name reading frequency — Wikidata

`data/name-frequency.tsv` counts how often a spelling is read a given way, over **Wikidata**
(CC0). The derived counts are released under **CC BY-SA 4.0**.

- <https://www.wikidata.org/>

## Word counts — Tatoeba

`packages/japanese-reader/src/word-costs.ts` tells how often a word is seen in kana. It was counted in the
Japanese sentences of **Tatoeba** and their index (`jpn_sentences` and `jpn_indices`), and changed: joined words
are taken apart, and only the kana behind the last kanji are kept. No sentence is in it. The file names the day of
the download and its sums, and `scripts/build-word-costs.ts` makes it.

`data/word-frequency.csv`, and with it `entries.frequency` of the dictionary, has how often the index names a word, mixed
with other sources: see [data/README.md](data/README.md#word-frequency-word-frequencycsv).

`data/noun-counters.csv` names Tatoeba where its sentences have a number with the counter beside the noun. No
sentence is in it either.

- Licence of the sentences and the index: **Creative Commons Attribution 2.0 France (CC BY 2.0 FR)**
- <https://creativecommons.org/licenses/by/2.0/fr/>
- <https://tatoeba.org/>, <https://tatoeba.org/downloads>

## Pronunciation audio

Word pronunciation audio is **synthesized with Google Cloud Text-to-Speech (Neural2 voices)** at
build time; it is not scraped from human-recording services. Use is subject to the
[Google Cloud Platform Terms of Service](https://cloud.google.com/terms).

## Bundled literature — Aozora Bunko

`assets/starter-book.txt` is 夏目漱石『夢十夜』(Natsume Sōseki, _Ten Nights of Dreams_), a
**public-domain** work obtained from [Aozora Bunko](https://www.aozora.gr.jp/). Additional
texts from Aozora Bunko and other sites are fetched at runtime, not bundled.

`test/corpus/bocchan.txt` is an excerpt of 夏目漱石『坊っちゃん』(Natsume Sōseki, _Botchan_),
also **public domain** and from Aozora Bunko. It is prose the tap-lookup consistency check
(`yarn check:tap-consistency`) measures against; ruby and Aozora markup have been stripped.

## Fonts

- **Space Mono** — Copyright 2016 Google Inc. All Rights Reserved. Designed by Colophon Foundry, licensed under the
  [SIL Open Font License 1.1](https://scripts.sil.org/OFL). (`assets/fonts/SpaceMono-Regular.ttf`)

## Acknowledgements

The kanji keyword and primitive-decomposition study features are inspired by and credit
James W. Heisig's _Remembering the Kanji_ method.
