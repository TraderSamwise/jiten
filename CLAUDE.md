# Jiten — agent instructions

Read [README.md](README.md) for a project overview, and
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — the canonical deep-dive reference for repo
architecture and conventions — before changing files.

This file is the one an agent is handed: Claude Code loads it automatically and loads nothing a
pointer names, so anything an agent must know before touching this repo belongs here rather than
behind a link. `AGENTS.md` points here. The two documents above stay where they are because they
are written for people as well — the README is the open-source front page and ARCHITECTURE.md is
the contributor reference.

## Before building a mechanism, run the one that is already here

Measure the **existing** code path against the exact failing inputs, and report
what it already handles, before designing anything to replace or supplement it.
The scope of the work is the delta, not the whole problem.

This is not hypothetical. A set-phrase matcher — an anchor index, a slot
verifier, a coverage harness, ~500 lines — was built and reverted in one
session (`cef58de`) because `smartLookupWithOffset` already deinflects the whole
substring, so 腹が立った, 飯を食っていたら, 頭を下げなければ, あぐらを掻いて and
しらを切る all resolved on tap before a line was written. The real gap was
particle substitution, worth about fifty lines. A measurement in that same
session had already put the existing hit rate at 87%; it was reported and then
designed past.

- Run the shipping function on the failing case first. One command.
- A measurement showing the current system mostly works is a stop sign, not
  background. Whatever it misses is the whole brief.
- Do not invent a requirement to justify a design. If the task is lookup, a
  page-marking feature nobody asked for is not evidence that an index is needed.

## The SRS schedulers are measured, not argued

`stores/simple-srs.ts` is a Midori clone and every scheduling rule in it has been changed
on simulated evidence; some tempting changes were measured and rejected. Read
[docs/simple-srs-decisions.md](docs/simple-srs-decisions.md) before editing it or the
simple-SRS branches of `app/(tabs)/lists/study.tsx`. Simulate a deck through
`nextSimpleReview` itself rather than reimplementing the rules — the lapse bug survived
every test for months because the tests called `simpleGraduate` directly and the defect
was in the argument the screen passed it.

## Reader lookup and furigana scoring is settled — measure before you touch it

Tap ranking, furigana resolution, counter readings and the deinflection rule
table have each been changed on measured evidence, and some tempting changes
have been measured and rejected. Read
[docs/reader-lookup-decisions.md](docs/reader-lookup-decisions.md) before
editing `packages/japanese-reader/src/{lookup,lookup-db,furigana,deinflect}.ts`.
It records what was decided, the numbers behind it, and — as importantly — what
does not work, so the same dead ends are not re-walked.

Both pipelines are deterministic given the built dictionaries, so changes there
are measured exhaustively rather than argued:

- **Taps** — resolve `smartLookupWithOffset` at every character of
  `test/corpus/bocchan.txt` with what the reader sends, 15 characters before the
  tap and 20 from it, before and after, and diff the matched span and the top
  entry (37,411 taps). `yarn sweep:tatoeba` judges the same on modern sentences
  with a known right answer. The committed gate over Bocchan is
  `yarn check:tap-consistency`, currently 98.3%.
- **Furigana** — resolve `resolveFuriganaBatch` over every kanji-initial
  substring of the corpus up to 8 characters (~54,900 surfaces).
- **Furigana rendering** — a change to `applyFuriganaToHtml` is invisible to
  that sweep, which only resolves readings. `yarn sweep:render` is the gate for
  it: the whole corpus rendered chunk by chunk, each chunk's HTML hashed, before
  and after.
- **Counters** — `counter_readings` is finite; resolve all 2728 distinct
  `combined_kanji` forms, which bounds any counter change exactly.

Drive the function with the options the screen passes, not with its defaults, and with the text as the
page has it. `resolveFuriganaBatch` was measured with `includeCounters` at its default, which the reader
never uses with counters off: 991 readings seemed to be lost that no page shows, and a release was held
for them (JTN-180). The reader also turns digits into full width before it builds a page. A test through
`useJapaneseReader` finds such a mistake at once. For taps the screen starts in automatic mode, so count
`autoLookupWithOffset`, with names, first and word mode second: #261 was counted in word mode, 615 of 637, and
readers had 462 (JTN-254).

The gate is a tripwire, not the judge: it counts taps that agree with each
other, and two taps agree perfectly well on a wrong answer, so a junk span that
swallows its neighbours can _raise_ the number. Read the diff; a rule picked by
the gate alone has already been the wrong one here.

Ship when every entry in the diff is an improvement, neutral, or a regression
you name and accept in that document. A regression nobody wrote down is not
accepted, it is unnoticed — record the trade there, not only in a commit
message.
