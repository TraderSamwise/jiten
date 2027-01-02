# Jiten — Architecture &amp; Internals

> This is the deep-dive engineering reference for Jiten's internals. For a project
> overview, quick start, and contribution guide see the root [README](../README.md).
> For third-party data/asset attribution see [THIRD_PARTY_NOTICES](../THIRD_PARTY_NOTICES.md).

Japanese ebook reader and dictionary app. Built with Expo (React Native) targeting iOS, Android, and web.

## Development

```bash
yarn              # install dependencies
cp .env.example .env
yarn web          # start web dev server
yarn ios          # build/install/open iOS simulator dev build
yarn android      # build/install/open Android emulator dev build
yarn test         # run tests
yarn lint         # check for lint errors
yarn lint:fix     # auto-fix lint errors
yarn format       # format all files with prettier
```

`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` is optional for local development. When it
is blank, the app runs without Clerk-backed auth.

### Release Environment Safety

Release and OTA commands run `scripts/check-release-env.js` before bundling.
Release bundles require `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` in `.env.production`,
the only settings file a cloud build receives; local override files such as
`.env.local` must not clear or replace release-required keys. If local
development needs auth disabled, keep that override local-only and verify
`yarn check:env` passes before `yarn update` or `yarn build`.

For an already-installed native dev build, start Metro directly:

```bash
yarn start --dev-client --port 8081 --clear
```

Only one Expo/Metro process can own port `8081`. If the simulator loads another
app's JavaScript bundle, stop that other Expo process and restart Jiten Metro.

### iOS Signing

Jiten has a native `ios/` directory and a share extension, so EAS uses bundle
IDs and capabilities from the Xcode project, not only from `app.config.js`.
When changing the iOS bundle ID or App Group:

- update the main app and share extension bundle IDs in native iOS project files
- keep both entitlements files on the same App Group
- ensure both Xcode targets have the App Groups capability enabled
- delete and regenerate the share extension provisioning profile after the App
  Group is linked, otherwise EAS can reuse a stale profile that does not support
  the group

Current personal-account identifiers:

- app: `tokyo.jiten.mobile`
- share extension: `tokyo.jiten.mobile.ShareExtension`
- app group: `group.tokyo.jiten.mobile`

### iOS Scene Life Cycle

From April 2027 Apple takes only apps built with the iOS 27 SDK (Xcode 27), and iOS stops such an
app at launch unless a scene owns its window. Expo SDK 54 does not do that:

- `plugins/with-ios-scene-life-cycle.js` declares the scene in `Info.plist`, takes the start of
  React Native out of `AppDelegate.swift` and adds `plugins/SceneDelegate.swift`, which starts it.
  Prebuild stops if Expo's `AppDelegate.swift` no longer makes the window as in SDK 54
- iOS can take the scene from an app in the background and give it a new one later. The window is
  kept for it, as a second start would put a second app into the same process
- `eas.json` names the build image with Xcode 27, since `sdk-54` has Xcode 26. The two belong
  together: with that image and without the plugin the app crashes at launch, as build 24 did
- Expo has this itself from SDK 58, and from 57.0.23 with `ios.enableSceneSupport`, but started
  React Native twice there as of 58.1.5 (expo/expo#55145). Once that is fixed, the upgrade can
  take away both files, the test, the line in `app.config.js` and the name of the image

## Monorepo Packages

The Expo app remains at the repository root. Reusable reader code lives in Yarn workspace packages:

| Package                                    | Path                            | Purpose                                                                 |
| ------------------------------------------ | ------------------------------- | ----------------------------------------------------------------------- |
| `@tradersamwise/jiten-reader-webview`      | `packages/reader-webview`       | Vanilla TypeScript WebView pagination, selection, highlight, and bridge |
| `@tradersamwise/jiten-reader-core`         | `packages/japanese-reader-core` | Reader HTML, text slicing, progress, toolbar, and reading helpers       |
| `@tradersamwise/jiten-reader-react-native` | `packages/japanese-reader`      | Jiten-compatible reader controller, lookup, furigana, and ReaderView    |

Packages must not import app stores, Expo Router screens, or concrete app
database modules. The high-level reader package owns a SQL-shaped
Jiten-compatible adapter contract; hosts provide the actual SQLite/dictionary
implementations and dictionary data.

### Publishing the packages

The workflow "Publish npm packages" (`.github/workflows/npm-publish.yml`) publishes what it is told to. Raise the versions before it, in one commit. Each package names the exact version of those it needs, so a new version has to be written there too, and in the app's `package.json`. Else Yarn takes the old one from npm in the place of the workspace's, or stops, as in the workflow, which installs by the lockfile.

- **`jiten-reader-core` and `jiten-reader-webview` go up together**, and with them the versions of both that `jiten-reader-react-native` names, and the one of webview that core names. `jiten-reader-react-native` is then a new version itself. Without that, "all" stops at it, with the other two published. Core writes the settings into the page as data (`#reader-config`), and webview's script reads them from there. Version 0.1.0 of each does it in another way, so with one old and one new the reader gets no settings.

## Testing

Tests use [vitest](https://vitest.dev/). Run with `yarn test` or `yarn test:watch`.

### SQLite test helper

`test/test-db.ts` provides `createTestDb()` — an in-memory SQLite database (via `better-sqlite3`) that implements the `WrappedUserDb` interface and runs all user DB migrations. This lets tests execute real SQL queries against the same schema the app uses.

```ts
import { createTestDb } from "@/test/test-db";

let db: ReturnType<typeof createTestDb>;

beforeEach(() => {
  db = createTestDb(); // fresh DB per test
});

afterAll(() => db.close());

test("example", async () => {
  await db.runAsync("INSERT INTO review_marks ...", [...]);
  const rows = await db.getAllAsync("SELECT ...");
  expect(rows).toHaveLength(1);
});
```

`createNativeTestDb()` in `test/native-user-db.ts` is the same database behind the native wrapper and a stand-in for op-sqlite that hides errors as the real driver does. Use it for code that depends on a write being refused.

`oldUserDb(release)` in `test/old-user-db.ts` is the database as an older release left it, and `fill()` gives it that release's rows. `db/old-database-upgrade.test.tsx` opens every one of them through the real providers, cuts the upgrade off at each write, and puts an older app back. Add the new migration count to `RELEASES` with each release that adds migrations.

### Test mocks

| Mock             | Path                              | Purpose                                                         |
| ---------------- | --------------------------------- | --------------------------------------------------------------- |
| React Native     | `test/__mocks__/react-native.ts`  | Stubs `Platform.OS` and `AppState` with simulated state changes |
| AsyncStorage     | `test/__mocks__/async-storage.ts` | In-memory key-value store                                       |
| Env              | `test/__mocks__/env.ts`           | Environment stubs                                               |
| SQLite (user DB) | `test/test-db.ts`                 | In-memory SQLite with full migration schema                     |

### Tests that read the dictionary

Without the dictionary in `assets/` they are skipped (`test/dictionary-db.ts`), so a green `yarn test` says nothing of them. CI runs them in a job of its own, `dictionary`, with the published files. If those cannot be downloaded, the job says so in a warning and stays green. Here:

```bash
gh release download v1 --repo TraderSamwise/jiten-data --dir assets --clobber --pattern dictionary.db --pattern dictionary-extended.db
yarn test:dictionary
```

- **An older file fails where nothing is wrong,** and the other way round: the counts need version 5 of the extended data, and the order of equal words goes by frequency from version 32 on.
- **A newly published dictionary can turn the job red** in a pull request that has nothing to do with it. Then the tests or the dictionary have to be mended on `master`.

### The bundles have to start

`yarn check:bundle-start` exports the bundles of the website and of the phones, as CI does in a job of its own, and opens each of their pages first, as an address does (`scripts/check-bundle-start.mjs`). It fails if anything throws while it loads, and if a module reads something of another one before that has a value. On phones three packages may throw, as they refuse to load without their native part. It checks the loading, not the drawing: a page that fails only as React draws it, or a promise that is rejected, is not seen. Nor is what only Android does, or what loads later, such as the web workers.

- **How it comes about.** Modules that import each other run in the order in which the first of them is asked for. What one of them uses at once, such as a key in a template string at the top level, may not be there yet. Put it into a module that imports neither, or use it only in a function.
- **Nothing else says so.** A browser throws "Cannot access … before initialization", and the website stays blank. Hermes gives `undefined` without a word, so on a phone a query has "undefined" in it. Vitest gives `undefined` too, and has another order than the bundle.
- `db/load-order.test.ts` runs each of the sync's modules first, in an order that no bundle may have today.

### React component tests (jsdom)

Tests that render React components (hooks, providers) use `@testing-library/react` with jsdom. Add `@vitest-environment jsdom` as a doc comment at the top of the test file — vitest picks this up automatically.

`db/sync-provider.test.tsx` is the reference implementation. Key patterns:

**Fake timers + async React effects:** The SyncProvider has chained async effects (reconciliation → token fetch → dirty check → sync). With `vi.useFakeTimers()`, any `setTimeout` or `setInterval` is frozen. Use a `settle()` helper that repeatedly advances timers by 0 and yields to the microtask queue:

```tsx
async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) {
    vi.advanceTimersByTime(0);
    await act(async () => {
      await Promise.resolve();
    });
  }
}
```

**Advancing time:** Wrap `vi.advanceTimersByTime(ms)` in `act()`, then call `settle()`:

```tsx
async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await settle(5);
}
```

**AppState simulation:** The react-native mock exposes `AppState._simulateChange(state)` to trigger foreground/background transitions:

```tsx
act(() => {
  (AppState as any)._simulateChange("background");
});
act(() => {
  (AppState as any)._simulateChange("active");
});
```

**Mocking heavy providers:** SyncProvider imports ~10 modules. Mock them all with `vi.mock()` before the import. Use `let mockUserDb` + `createTestDb()` for the real SQLite database (enables testing actual DB reads/writes in the provider). See `sync-provider.test.tsx` for the full mock setup.

**The study screen:** `test/study-screen.tsx` renders `app/(tabs)/lists/study.tsx` itself on a local database: `openBench()` makes a list, `openStudy()` opens it, `tap()`, `flip()` and `wait()` act on it, and `shown()` says which word is in view. `test/study-random.test.tsx` studies at random with it and compares the cards, the review log and the statistics with a plain record of the answers. Raise its `SEEDS` after a change to the screen.

**The keys of the study page:** on the web, `study.tsx` listens to the whole document, and stays mounted below other pages and tabs. `lib/study-keys.ts` decides which keys are the card's: none while another page, a dialog or a spinner is in front, an input method is composing, or Ctrl, Cmd or Alt is held. A text field keeps its keys, and a button that Tab went to keeps Enter and Space. A click, a rating and coming to the page let go of the focus, so that Enter turns the next card. `test/study-keys.test.ts` presses them in the real web build.

**Platform-specific module resolution:** `user-provider` has `.native.tsx` and `.web.tsx` variants with no bare `.ts` file. Vitest can't resolve the bare import, so an alias is added in `vitest.config.ts` pointing to the web variant.

## Platform Polymorphism

This project runs on both native (iOS/Android) and web. React Native's `Alert.alert`, gesture handlers, and filesystem APIs behave differently (or don't work at all) across platforms.

**Rule: use polymorphic modules instead of `Platform.OS` switches.**

Polymorphic modules use Metro/webpack's platform extension resolution (`.web.ts` / `.native.ts`). The bundler picks the right file automatically — no runtime branching needed.

### Existing polymorphic modules

| Module                                   | Purpose                                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `lib/confirm.{web,native}.ts`            | `confirm(title, msg)` and `alert(title, msg)` — wraps `window.confirm`/`window.alert` on web, `Alert.alert` on native |
| `lib/apply-theme.{web,native}.ts`        | Light, dark or the device's own colours. On web NativeWind's `"system"` would take away the class for dark            |
| `db/user-provider.{web,native}.tsx`      | SQLite database provider — uses `expo-sqlite` web adapter vs native                                                   |
| `components/ReaderView.{web,native}.tsx` | WebView reader component                                                                                              |
| `lib/audio-player.{web,native}.ts`       | Plays a word's MP3 for `playEntryAudio()` (`lib/audio.ts`), which drops all but the last one asked for                |

On web one audio element plays every sound, and it is loaded in each click or key press until a sound has played. Safari may only let an element play outside a click if it was used in one before, and by the time a word is read from the database its click is over. `expo-audio` is for native only: on web it drops the promise of `play()`, so a sound that has to give way to the next would bring up the error screen. On native a player only ends with `release()`: after `remove()` alone it plays on.

### Sound on an iPhone

The only sounds are the recordings of words, all by `expo-audio`. Each iPhone app has one audio session, which that package and the one for speech recognition share. `readySession()` (`lib/sound-session.ts`) sets it just before each recording:

- **With the silent switch on** a word is heard if its button was tapped, and not if it plays by itself, as after turning a card or in a game.
- **The music of another app** plays on beside either. So nothing has to be given back to it, also if a recording never ends.
- **In voice mode no word sets the session**, from before the first card listens until the study page is closed, as another mode would take the microphone away. Another tab only covers the page. Speech recognition sets its own each time it starts, in which the switch does nothing: from then on every word is heard, as before. If it never starts, as without the permission, words play as the last one before did. It leaves its session behind, so the first word after it puts it right, once the phone says that nothing listens any more.
- **Not changed:** `expo-audio` switches the session on for each word and off 0.1 seconds after it, also in voice mode. If the next card listens by then, that may disturb it.

Android and the website are as they were. None of this was heard on a real iPhone; it is from the source of `expo-audio` 1.1.1 and of `@jamsch/expo-speech-recognition` 0.2.15.

### ESLint enforcement

Importing `Alert` from `react-native` is banned via `no-restricted-imports`. Use `confirm()` or `alert()` from `@/lib/confirm` instead. The polymorphic wrapper (`lib/confirm.native.ts`) is exempted from this rule.

## Linting and Formatting

- **ESLint** with TypeScript, React Hooks (exhaustive-deps), and Prettier rules
- **Prettier** for consistent formatting
- **Pre-commit hook** (husky + lint-staged) runs `tsc --noEmit`, eslint, and prettier on staged files automatically

Config files: `eslint.config.mjs`, `.prettierrc`

## Reader Architecture

The reader is a vertical Japanese ebook reader with interactive furigana, tap-to-lookup dictionary, and streaming pagination. It supports three content sources: Aozora Bunko (public domain literature), Syosetu (web novels), and plain text file imports.

### High-level flow

```
Book content (raw text / Aozora markup / HTML)
  → packages/japanese-reader-core/src/aozora-parser.ts (parse markup to HTML)
  → reader-furigana.ts (inject <ruby> tags based on JLPT level settings)
  → reader-model.ts (slice into streamable chunks by visible char count)
  → reader-html.ts (wrap in full HTML document with CSS + JS)
  → ReaderView.{native,web}.tsx (render in WebView/iframe)
  → packages/reader-webview/src/*.ts (pagination, gestures, highlight, dictionary lookup bridge)
```

### Pagination engine (`packages/reader-webview/src/`)

The reader uses **column-based vertical pagination** in a WebView:

1. Content is placed in a `vertical-rl` (right-to-left) writing-mode container
2. `paginate()` measures how far the lines go, divides by column width to get total pages, and pads the last page to its full width
3. Navigation sets `scrollLeft` to show the target page (columns flow right-to-left)
4. `alignToTargetChar()` shows a specific character in the rightmost visible column — used when a book is opened and to preserve reading position across font size changes and content reloads. It pads the beginning so that this line starts a page, and pages are turned from there: a page is always a multiple of the column width, so no turn is cut short where the loaded text ends. Text that arrives before the page keeps that grid
5. Streaming prefetch: `replaceOffscreenContent()` swaps in next-slice HTML into the right (offscreen) side; `prependBackSlice()` prepends content for backward navigation
6. Once 40 pages are behind the reader, `letGoOfReadPages()` takes away all but the last 20 or more, or each page turned would be measured against everything read in a sitting. It is the page that does it, as only it knows its pages, and never during a turn, a drag or a highlight. Whole pieces go, so the lines that stay do not move, and the page says where it begins now (`frontLetGo`). Turning back to there brings the same lines again, as `sliceContent()` cuts a paragraph in the same places wherever one comes from. Text far ahead, after a long way back, stays

No virtual DOM or framework — vanilla TypeScript compiled to a single JS bundle embedded in the HTML.

#### Where per-slice work goes

The reader never holds a whole book. `sliceContent(model, startChar, cpp * 3)` cuts a
**slice** of three pages — about 600 characters on a phone, 1800 on a tablet, per
`calcCharsPerPage`, and on to the end of a paragraph — and `renderSliceHtml` in `use-japanese-reader.ts` turns it into HTML:

```
sliceText → getBaseSliceHtml      (aozora/markup → HTML)
          → getFuriganaSliceHtml  (extractSurfacesFromHtml → resolveFuriganaBatch → inject <ruby>,
                                   with the book's pinned readings beating every surface)
```

Slices are cached 48 deep, keyed on the slice, the furigana settings and the book's
pinned readings, and rendered
**ahead** of the reader — `replaceOffscreenContent` swaps the next one in offscreen and
`prependBackSlice` prepends for backward navigation. So anything that must annotate the
page belongs in `renderSliceHtml` beside the furigana pass: it gets the raw slice text
before ruby injection, it is already async, already cached, and already off the critical
path. Two things it is not: `syncBookmarkHighlights` takes bare _surfaces_ and highlights
every occurrence, so it cannot express a per-occurrence span; and there is no whole-book
pass to hook, by design.

**The marks for saved words** come from `analysePage()`, which looks up every stretch of the loaded
text that could be a word. That takes a second or more on a phone, on the thread that also answers
taps, so its loops await `givingWay()`, which lets those in between every 16 ms. One analysis runs at a
time, and the next one keeps what it found: pages turned meanwhile would otherwise begin it anew.

#### Key modules

| File                                          | Purpose                                                                                                                      |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `packages/reader-webview/src/pagination.ts`   | Page measurement, navigation, scroll alignment, streaming content swap                                                       |
| `packages/reader-webview/src/state.ts`        | Global state: current page, column width, char offsets, DOM refs                                                             |
| `packages/reader-webview/src/drag.ts`         | The selection by mouse or finger, in positions that stay with their characters                                               |
| `packages/reader-webview/src/highlight.ts`    | CSS Highlight API (with Safari `.highlight` class fallback) for word selection                                               |
| `packages/reader-webview/src/text.ts`         | Tree walker for visible text (skips `<rt>`), caret resolution from tap position                                              |
| `packages/reader-webview/src/touch.ts`        | Swipe detection (page turns), tap (dictionary lookup), drag select, long press                                               |
| `packages/reader-webview/src/furigana-pin.ts` | The run a long press is asking about: the ruby's base with the kana in front of its word, or the kanji run around the finger |
| `packages/reader-webview/src/mouse.ts`        | Click select, drag select, alt-click for context menu                                                                        |
| `packages/reader-webview/src/bridge.ts`       | `postMessage` listener: font size changes, scroll-to, highlight, content streaming                                           |
| `packages/reader-webview/src/index.ts`        | Initialization: setup content, attach handlers, apply initial scroll                                                         |
| `packages/reader-webview/reader.css`          | Vertical writing mode, ruby styling, highlight pseudo-element, page controls                                                 |

### Content pipeline

#### Aozora parser (`packages/japanese-reader-core/src/aozora-parser.ts`)

Converts the text of a book to HTML, `bookTextToHtml()`. How a line is split into text, words with readings and notes is decided in one place, `readLine()` (`book-notation.ts`), which the text model counts by too. There are three formats: `aozora` for Aozora's texts and imported files, `marked` for Syosetu chapters and articles, where only a word after `｜` has a reading and all else is text, and `plain`.

- Ruby: `｜漢字《かんじ》` → `<ruby>漢字<rt>かんじ</rt></ruby>`. Without `｜` the reading belongs to the run of kanji before it (`々` and a described `※［＃…］` included)
- Bouten (emphasis dots): `text［＃「text」に傍点］` → `<em class="bouten">text</em>`. Every kind of dot is shown as this one, in a download too, and every kind of side line (傍線) as a plain underline, on its own side
- Strips header/footer boilerplate, heading annotations, indent markers
- Halfwidth punctuation → fullwidth (for vertical text consistency)
- `hasAozoraMarkup()` detects format; `plainTextToHtml()` wraps plain text in `<p>` tags
- Both converters escape the book's text, so `&amp;` or `<b>` in it is shown as written
- `aozoraXhtmlToText()` turns an Aozora download that has no `<ruby>` into Aozora's own text notation before it is parsed, so that the app can add its readings. `noteFormatting()` first adds the notes Aozora's text would have on its dots, side lines, indents, pictures and text at the end of a line. Notes are not counted, so its length and places are what they are without them, which `withLayout()` makes sure of
- A block in an imported text, `［＃ここから２字下げ］` to `［＃ここで字下げ終わり］`, has its note put on each of its lines by `noteBlockLines()` when the book is opened, as `noteFormatting()` does for a download, so a slice can start anywhere in it. The next block of its kind ends it, and one that never ends is none. Stored text, lengths and places stay as they are
- A line that is all a heading, `［＃「第一章」は大見出し］` or between a pair of notes, is a `<p>` with the class a download's `<h3>` to `<h5>` has. It stays a `<p>`, as highlights, bookmarks and readings go by that tag
- `［＃地付き］` and `［＃地から２字上げ］` put what follows at the end of a line of its own, as Aozora's markup does
- A gaiji, `※［＃「目＋爭」、第3水準1-88-85］`, is shown as the character its note names, by its code in Unicode or JIS X 0213 (`gaiji.ts`, with a table made by `scripts/build-gaiji-table.py`), and as `※` if it names none. Other notes are not shown
- **A picture** has words in its place, as no book here comes with its pictures: `[picture]`, or `[picture: 鼻の略図]` if the book says what it shows. That is in the note of a text, `［＃鼻の略図（fig1.png、横320×縦240）入る］` or `［＃「鼻の略図」のキャプション付きの図（…）入る］`, and in the `alt` of a download's `<img>`. The stylesheet draws the words (`.picture`), so they are no text of the page: lengths and places of books that are already here stay, nothing is looked up in them, and a screen reader has them as the name of an image. Shared articles lose the pictures in their text when they are imported, and have no words for them
- Only an Aozora download with `<ruby>` is shown as markup, reduced by `keepBookMarkup()`, with its gaiji and notes treated the same by `showAozoraMarkup()`; from any other source tags are text. The blank lines it ends in are taken off, or they would be a page to turn to after the book is read; their line breaks stay in the text, as places count them
- An indent, noted as `［＃３字下げ］` or a block of a download (`jisage`, `chitsuki`, `burasage`), runs along the line and takes at most half of it. Aozora's markup has it as `margin-left`, for lines that run across. Here that would be blank space beside the block, so `turnBlocks()` turns it

#### Text model & slicing (`lib/reader-model.ts`)

Handles format-aware text measurement and slicing for streaming pagination:

- `parseBookContent()` → `TextModel` with total visible char count
- Readings, notes and the `｜` before a word with a reading are not counted. Any other bar or bracket is on the page and counts. Places that were saved when some of those were not counted are converted by `placeNow()` (`former-places.ts`) once, when the book is opened: a book whose stored length is not today's was counted differently. From 28 December 2026 on that was so on phones, which found no readings and showed `坐《すわ》って`: Hermes, their JavaScript, gives the groups of `matchAll()` no names, as Node and browsers do, so a pattern that is read with it goes by the numbers of its groups. So a place is always saved with the length it was counted in, and neither without the other
- `visibleTextLength()` counts chars in HTML (skips tags, `<rt>` content, treats `&amp;` etc. as 1 char)
- `sliceContent()` extracts a chunk at a visible char offset with format-aware boundary snapping,
  and keeps a paragraph of up to 3,000 characters whole. A longer one is a paragraph for each part on the page. Its parts are counted from its start and end with a sentence, so they are the same wherever the book is opened, and the line breaks between them stay where they are
- An Aozora download with `<ruby>` is cut as the markup it is, and keeps its own readings and its own count of places. `markupLines()` finds where that can be done without the page showing it: where a line ends with a character that is seen, outside frames, tables and lists. A block that goes on is closed and opened again. What stands between two lines without a place, such as a picture or a blank line, belongs to the piece after it, and `replaceOffscreenContent()` in the page takes it away with that. So a line is never broken, and a slice can be as long as the longest line, 10,000 characters in 吾輩は猫である. Until JTN-328 such a book went to the page whole, and turning a page took longer the further on it was
- `calcCharsPerPage()` estimates viewport capacity from font size and furigana toggle
- `calcTotalPages()` derives total pages for the progress bar

#### HTML generation (`lib/reader-html.ts`)

`generateReaderHtml(content, options)` wraps content in a full HTML document:

- Injects CSS (theme colors, font size, line height)
- **Line height must ALWAYS be a whole number of pixels, set explicitly in px units.** Fractional or relative line heights (e.g. `1.5`) cause sub-pixel drift in `columnWidth`/`lineW` calculations, breaking page alignment. Non-furigana: `Math.round(fontSize * 1.5)px`. Furigana: `fontSize * 2px`. This invariant must hold in `reader-html.ts`, `[bookId].tsx` (both `reloadContent` and `setFontSize` messages), and the fallbacks in `pagination.ts`.
- **Nothing should make a line or a block wider than whole lines.** A page is a whole number of lines wide, so all text after it would be off the grid, and cut in half at page edges. In `reader.css` that is why raised, lowered and resized text has no line height, a frame is an `outline`, a rule has a negative margin, and emphasis dots are drawn where a line has no room for the browser's. Raised, lowered or very large words that have a reading still do it, as there is no room for them
- Embeds content in `<div id="page">`
- Puts the character to open at, slice id and bounds, total chars and theme into a data block, `#reader-config`, which the script reads into `window.__READER_CONFIG__`
- Appends the reader JS bundle. No script in the page may change from one page to the next, as the website's [content policy](#response-headers-of-the-website) knows them by their hashes

#### Slice-local post-processing invariant

All optional reader post-processing after base content/slice generation must be **slice-local**.

Required:

- operate on the current slice HTML/text only
- cache by slice identity (`startChar`, `charCount`, format) plus relevant setting keys
- cost must scale with visible slice size, not total book size or total user data size

Allowed global work:

- book parse/model creation
- source-furigana / format detection
- static theme/config setup

Forbidden patterns:

- precomputing a global reader transform dataset from the entire bookmark library
- work on toggle/reload that scales with total bookmarks, total dictionary entries, total lists, or full book length
- full-book DOM scans in the WebView for optional transforms

If toggling a reader option can trigger work proportional to total bookmarks, total library size, or total book size, the implementation is wrong.

### Furigana system (`lib/reader-furigana.ts`)

Generates `<ruby>` annotations for kanji based on user's JLPT level settings. The pipeline:

1. **Build kanji set** — `buildFuriganaKanjiSet()` queries dictionary for kanji at enabled JLPT levels. Returns `{ all: true, chars }` or `{ all: false, chars, enabledLevels }` where `enabledLevels` is a `Set<number>` of which JLPT levels are toggled on (5=easiest, 1=hardest).

2. **Extract surfaces** — `extractSurfacesFromHtml()` scans visible text for kanji substrings (up to 10 chars). Also scans backward through preceding kana (up to 4 chars) to capture mixed kana-kanji words like しょう油, お寺, ご飯.

3. **Batch dictionary lookup** — `resolveFuriganaBatch()` → `batchLookup()` runs a three-phase query:
   - Phase A: Find entry IDs by kanji table search
   - Phase B: Batch fetch kanji forms, kana readings, common flags
   - Phase C: Select best match per surface (prefer common entries, deinflect conjugated forms)
   - Returns `FuriganaEntry` objects with `kanjiPart`, `reading`, `kanjiPartLen`, optional `wordJlpt` (word-level JLPT), and optional `readingPattern`.

4. **Strip okurigana** — `stripOkurigana()` isolates the kanji portion from inflected words (e.g., 食べる → kanji=食, reading=た) so `<ruby>` wraps only the kanji. Kana in front of them are left out too, お金 → かね over 金, by `withReading()`, which names them in `data-front`. 来る is read as the form on the page (来た → き), not as its dictionary form.

5. **Apply to HTML** — `applyFuriganaToHtml()` is a single-pass state machine that:
   - Skips HTML tags, existing `<ruby>` blocks, `<rt>` content
   - Uses longest-first matching (しょう油 wins over 油 alone)
   - Respects paragraph boundaries (never matches across `</p><p>`)
   - Applies three-tier word-level JLPT filtering (see below)

#### Which words get furigana

`shouldShowFuriganaForSurface()` shows a word if one of these fits. Each row of the settings has levels of its own:

- **By kanji**: it has a kanji of these levels.
- **By word**: the word itself is of these levels.
- **Special readings**: a word of these levels that is not read as its kanji are elsewhere, 今日 (きょう) and 部屋 (へや).
- Under "Advanced furigana": a word of these levels that is read mostly by kun-readings, mostly by on-readings, or by both.
- Counters and names have switches of their own. With names off a name gets none, whatever fits.

"Other" is a kanji or word without a JLPT level. The last two rows ask `classifyReaderReadingPattern()` (`packages/japanese-reader-core`), which splits the reading among the readings of the kanji. It knows voiced sounds (しんぱい), doubled ones (きって), the stems of verbs (うけつけ) and 々. A reading that cannot be split is special, and so are some that only seem to split (一人, 友達).

### Dictionary lookup in reader

#### Smart lookup (`lib/smart-lookup.ts`)

On tap in the reader:

1. `resolveCharacterAt()` maps tap coordinates to the character under them, as a text node + offset (ruby-aware, skips `<rt>` and `<rp>`). A long press and a right click use it too. A drag uses `resolveCaretAt()`, the nearest gap between two characters: over the far half of a character that is the one behind it
2. Reader sends text window (context before/after tap point) to React Native via `postMessage`
3. `smartLookupWithOffset()` finds the best dictionary match around that position, using deinflection for conjugated verbs; `autoLookupWithOffset()` weighs names against it
4. `selectionLookup()` handles drag-selected text, expanding boundaries to find longer matches
5. `nameLookup()` searches the extended DB for proper nouns (when name mode is enabled)
6. `tapInOldForms()` (`lookup-old-forms.ts`) asks again for the text in new forms where it has an old one: 讀者 is in the dictionary as 読者. A word that older books write with a kana less, 始る, is looked up as 始まる, from the list in `short-okurigana.ts`; the furigana and the marks of saved words use it too
7. Result displayed in `DictionaryPopup`; matched text highlighted in reader via bridge message

The scoring that picks _which_ match and _which_ entry — and the furigana
resolution above it — is tuned against a committed corpus. See
[reader-lookup-decisions.md](reader-lookup-decisions.md) for what each heuristic
is for, the measurements behind it, and the approaches that were tried and
rejected.

### Book storage

Books are stored in the user SQLite database:

```sql
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'import',  -- 'aozora', 'syosetu', 'import'
  aozora_id INTEGER,
  source_id TEXT,
  raw_content TEXT,                        -- original text (Aozora markup or plain)
  html_content TEXT,                       -- cached parsed HTML (if pre-processed)
  scroll_position REAL NOT NULL DEFAULT 0, -- share read, before March 2026; char_offset replaces it once a place is saved
  char_offset INTEGER NOT NULL DEFAULT 0,  -- absolute visible char index
  total_chars INTEGER NOT NULL DEFAULT 0,
  font_size INTEGER NOT NULL DEFAULT 22,   -- per-book font size (14-32)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_read_at TEXT,
  is_default INTEGER NOT NULL DEFAULT 0
);
```

Reading position is persisted as an absolute char offset. On resume, `alignToTargetChar()` uses the char offset for pixel-accurate restoration regardless of viewport size changes.

### The place in a book

`useJapaneseReader()` saves the place through `saveProgress()` of the book source (`app/(tabs)/reader/book-source.ts`). A place that has not changed is not saved as an edit, as that dates the row, and the newest row wins on every device.

- **A quarter of a second after a page is turned** (`READ_PROGRESS_FLUSH_MS`). Pages turned meanwhile do not start the wait anew, and are one save. The sync still runs at most every 30 seconds.
- **At once when the app leaves the front.** `AppState` says so on a phone, and on web for a tab that is hidden or closed. A tab that closes or is loaded again is gone before the write ends, since expo-sqlite takes several messages to its worker for one. So a reload can lose what the last quarter of a second changed.
- **When the reader closes**, or the book source is replaced.
- **During a jump**, each of these saves where it is going, and the place is saved again if it fails.

The book source is `null` until the user's database is open, and the reader waits for it. Only a database that is open can say that a book is missing, which leads to the library. If a link comes before the library has made the starter book, `loadBook()` makes it.

The page makes a new book source whenever a sync has brought rows, or has failed and may have (`lastPullAt`). If the place is another now, and none is unsaved here, the book opens again at that place. Otherwise the next page turned in a tab that was left open would win over what was read on another device since.

For the same reason opening a book does not date its row: a tab that the browser opens again is there before the first sync. That goes for `markOpened()`, so other devices hear that a book was opened only with the next change to it. It also goes for what is only worked out on opening (`isDerived`): a place that is counted anew, as in a book that was never opened or was last read in a build that counted otherwise, and that the end is on the page the book opens at. Another device works it out for itself when it opens the book, or hears of it with the next change. It is stored only if the row is still the one that it was read from, or is at the same place.

A text that is all on the page it opens at is the exception, as finishing it takes no page turn: that is dated, so that the other devices hear of it. If a smaller screen had a later place in it, that place goes back to the start.

#### Jumps, and the end of a book

- **The way back from a jump.** The slider goes by whole percents, which are 3,400 letters of a long novel, so also a touch that was not meant loses the place. `jumpToPercent()` keeps the place that it leaves, and the foot of the page offers it (`WayBack` in `app/(tabs)/reader/[bookId].tsx`), until three pages were turned since (`TURNS_TO_READ_ON`), where quick turns that overtake each other count as one, or until the page is at that place again. A jump that fails leaves it as it was, and it is announced as it comes up. Of several jumps in a row it is the first one's place. It is kept in memory only: where the jump went is saved as the place at once, and a book that is closed there has no way back.
- **The end.** `nextPage()` in the web view tells of each try to turn past the last page (`pastEnd`), by a swipe, a key or the button, once the turn to it is over. The app then says "End of the book" over the page, for three seconds or until the place is another, and to a screen reader. So the button for the next page can still be pressed there (`aria-disabled`, and as pale as when it is off). Not while more of the book, or a jump, is still on its way.
- **Keys.** The web view turns the page at an arrow, and tells the app of arrows and of Escape (`key`): a turn closes the popup, which is about a word of the page before, and Escape the popup or the settings, these as "Cancel" does. On the website an opened book gets the focus, so that its arrows work at once, unless someone has gone to a control or a dialog is open. On phones and iPads it gets none by itself. An arrow with Alt, Ctrl or Command is left to the browser. If the book gets another size, only the toolbar beside the word goes, as the word is somewhere else then, and an explanation stays.
- **100 percent** in the library and on the slider is only for a book whose last page was reached (`read_complete`). Short of it they say 99 at most.

#### The letter size (`db/letter-sizes.ts`)

The size is in the row of the book, and there the newest row wins with all that it has. So a size chosen on a device that had not synced for a while used to take the place back to where that device had last seen it. Now a new size does not date the row. `saveLetterSize()` notes it in `sync_meta` (`letter_size:<id>`), and the next sync puts it on top of the newest version of the book, 1 ms later. `db/letter-sizes.test.ts` and `test/book-place-and-letter-size.test.tsx` cover what follows.

- **The place goes by when it was read.** A pull brings the newer place and leaves a size that is still noted. The note goes once the cloud has taken the row, so an upload that breaks off is made up for, on top of what came meanwhile. If the cloud took the row and only [its answer was lost](#an-answer-that-was-lost), the note goes with the next sync, before the size could replace one that another device chose since.
- **The size stays when somebody reads on.** A device that read without having heard of the size takes it from the cloud before it sends the place, 1 ms later again, as the same row can already be on its way with the old size. For that the sync asks for the sizes of the books that it is about to send and of those with a noted size. That is one request for each 1,000 books, and only if another device has sent something since.
- **If two devices choose one**, the one that syncs last has it.
- **When nothing tells which size is the later one**, the size here stays, unless the book is newer in the cloud, or is one of which this device [is unsure](#an-answer-that-was-lost). That is so for a size from an older build that was not sent before the update, for one in a backup, and after the cloud was lost, as it can be an older copy. So the first sync after each of these asks for the sizes of all books, and notes those that differ. `letter_sizes_noted` says that this is done, and `takeNothingAsSent()` clears it. After a restore it holds the ids of the books whose size the file changed, or that came with it, and only of these the size here stays: of the others it was known already, so a size that another device chooses before the next sync counts as later (`keepSizesNoted()`). A device without room cannot note it and asks again with each sync. If that first sync then breaks off, the next ones ask for all sizes again until one gets through, as the cloud may have had no books yet: another device can be the first to send a book, with another size under the same date, and that size is then taken. The same goes for the first sync after a restore. In a backup, a book with a size that the cloud has yet to hear is dated 1 ms later (`dateNewSizes()`), so that it also replaces the same version on the device that it is restored to.
- **It counts as unsent** for an account switch and a hard sync (`hasUnsentChanges()`, `hasChangedSince()`). That of a book that is only previewed stays on the device until the book is saved.
- **Older builds** still date the row, and send the size they know if they read on before they have heard of a new one. Those from before the compare, up to Build 25, hear of a size only with the next place, as the row is older than their last sync.
- **Not covered:** a size that is chosen after the app was rolled back to an older build, if it was not sent before the next update: nothing then asks for the sizes again. Nor does such a build settle the ids that a restore left in `letter_sizes_noted`, so after the next update a size that another device chose meanwhile can be undone once. A backup with such a size replaces a size that was chosen on the same device since, if no sync came between. A device without room cannot take the size from the cloud, and sends a place that was read there with the old one. Saving a book to the library or taking it out dates the row too, and sends the place that the device has. If one device sends a place in the very moment in which another sends a size, or its place arrives late, the size can be lost, and has to be chosen again. So can a size if the upload of an earlier one, which was given up, arrives just as that device syncs again. The shortest case: one device reads a page, another chooses a size, both sync at once, and the row with the page arrives last. The same happens if the answer to the upload of the size was lost: until the cloud began to note [what it took](#an-answer-that-was-lost), the size was then sent a second time, which could save it by chance. The shortest case of that: one device chooses a size, the answer is lost, and a device on OTA 48 that has not heard of it reads a page and syncs. A hard sync of a device with a new size for a book that is dated in the future is refused once, as if the book had been changed meanwhile.

### Reader settings (`stores/settings.ts`)

Persisted via Jotai atoms → AsyncStorage:

- **Furigana levels**: `readerFuriganaLevelsAtom` — toggles for N5, N4, N3, N2, N1, nonJouyou, all
- **Page animations**: `readerPageAnimationsAtom` — boolean for page turn transitions

Font size is per-book (stored in `books` table, see [The letter size](#the-letter-size-dbletter-sizests)). Furigana levels and page animations are global.

### Book discovery

Everything from Aozora and Syosetu comes in through `download()` (`lib/download.ts`). It gives up when a site has sent nothing for 30 seconds, not after a set time in all, so a slow download that still comes in is left alone. It listens for progress with an XMLHttpRequest, since `fetch` on iOS and Android does not report any. On web the proxy passes each part on as it arrives, so keep it streaming. Vercel may keep an answer for the next who asks, a day for Aozora and 5 minutes for Syosetu's search, but only a whole one: for these the proxy first waits up to 3 seconds for all of it. A novel of Syosetu is never kept, as it can be revised. It ends a download after 55 seconds or 20 MB, before `maxDuration` in `vercel.json` would. A list that could not be loaded shows `LoadFailed` with a button to try again.

#### Aozora Bunko (`lib/aozora-api.ts`)

- Downloads CSV catalog ZIP (~20K public domain books), caches in memory
- `searchBooks()` — gives every book that has each word of the query in its title (with subtitle) or in the name of an author, translator or editor. The title itself comes first, then the title with a subtitle, then titles that begin with a word. `searchKey()` (`lib/search-key.ts`) makes old and new kanji, wide and narrow letters and names with or without a space, `・` or `＝` alike; the table (`old-forms.ts` in the core package, which the reader uses too) has the old forms of the jōyō kanji and other forms found in names
- `fetchBookContent()` — downloads XHTML, strips boilerplate, returns raw text. It throws if the page was cut off or does not hold the book, so that part of one is never stored
- Pages are read with `decodeText()` (`lib/decode-text.ts`): about a hundred books are on other sites, some in UTF-8

#### Syosetu (`lib/syosetu-api.ts`)

Its pages and the button to them need the [flag](#flags-libflagsts-storesflagsts) `syosetu`. Novels that were saved stay in the library and open without it.

- `searchNovels()` — queries `api.syosetu.com` for web novels by title/author: the 30 best rated, and how many match in all, which the screen says if there are more
- `fetchTableOfContents()` — paginated chapter list from `ncode.syosetu.com`, all of it or an error. A story in one part has no list: it is given as chapter 0. The dates in the list, in Japanese time, give each chapter `numberedAt` (when a chapter last came in at its number or before it) and `revisedAt`
- `fetchChapterText()` — scrapes chapter text from novel HTML, with its readings in Aozora's notation

#### Storing a download (`hooks/useDownloadedBooks.ts`, `lib/saved-books.ts`)

Both sites' screens open and save books through `useDownloadedBooks()`. It looks in the database at each tap, since the limit on recent books and a sync change what the list shows. `addDownloaded()` keeps one copy per `source_id`, with the place that was reached in it.

A sync brings the rows of books before their texts, and can be cut off between them. When such a book is opened or saved from the site's list, `addFromCloud()` first asks the cloud for that text, with the sync's `fetchText()`. The site's can differ by now, as a chapter is revised or a newer build reads the page differently, and each device would keep its own for good, while the place in the book is shared. The site is asked if the cloud has no text, fails or takes more than 10 seconds, and right away if there is no connection to an account. The text from the cloud is as old as the copy, so `created_at` stays and with it the "Revised" mark. For an old unsaved copy to last once it is opened, the limit on unsaved books goes by `last_read_at` too. Two devices still end up with different texts if the first was cut off before it sent its own and the second sends one from the site first, or if the cloud does not answer the second in time. An unsaved copy then gets the date of the site's text, which can reach the other device too, and its older text loses the mark.

A Syosetu chapter is known only by its number, which moves on when the author inserts another before it. So a stored copy counts as the listed chapter only if its title ends the same and it is not older than `numberedAt`; otherwise the chapter is stored as a new book, and the other stays. Not noticed: a chapter that was deleted, if the one now at its number has the same title. A copy older than `revisedAt` still opens, marked in the list, and "Download again" stores the text of today beside it. That is never done unasked, since the place reached belongs to the older text. The age of a copy is its `created_at`, also for a saved book that a sync brought without its text and that got it here, so a revision from before that is marked although the text has it. Noting the time on the device instead does not work: the sync can still write the older text into the row, and the mark would then be missing.

#### Files from other apps (`app/+native-intent.ts`, `lib/incoming-file.ts`, `app/import-file.tsx`)

- From build 28 on, Files, mails and messages offer Jiten for texts and for `.jiten` lists. What is offered stands in `app.config.js` and is part of the native build. All else is JavaScript
- The system hands over the address of the file as a link, which expo-router would take for a page. So `redirectSystemPath()` keeps the address in memory and leads to `/import-file` with a number. No link can name a file, and the page reads only what iOS has put into `Documents/Inbox`, or a `content:` address on Android. There it reads a copy, as `expo-file-system` reads the bytes of other apps' files only so
- What is in the file decides, not its name: a list goes to the import of lists (`useListImport()`), a text to that of books (`readBookText()`, `useStoreBook()`), the same as behind the buttons. Nothing is stored before the person agrees. A backup is not restored from here: the page says so and opens Settings. A file over 50 MB, one that is no text, or one that is not there any more is refused with the reason
- iOS's copy is deleted once the file is done with, also after a refusal
- When the app starts afresh, as for an update, the system hands over the same file again. It then opens what the file led to before (`pathOfDone()`), and does not ask twice: on iOS if the copy is gone, as one that is there is another file of that name, and on Android for five minutes
- **Not covered:** Android names few files, so a text can be called by its first words. If it starts the app afresh later than that, the app asks once more. Most apps there send a `.jiten` file without saying what it is, which needs "Import" in Lists. Phones also offer Jiten for other plain text, such as `.csv`. The website

#### Shared articles (`lib/share-extension/`, `ShareExtension.tsx`, `app/import-article.tsx`)

- `preprocessing-src.js` runs in the web page: Readability finds the article, and `webPageToText()` gives its lines and readings. `yarn build:preprocessing` bundles it. It is part of the native build, so an OTA update does not change it
- The extension leaves the article as a file in the folder that it has in common with the app (`lib/share-extension/article-file.ts`), and opens the app with a link that names it. A file stays for a day, as the app can start afresh while it opens the article, and gets the same link again, and as the first download of the dictionary comes before any page. It goes when the app starts, or the next article is shared or opened, after that. A link that comes again later than that leads to the library. `ShareExtension.tsx` is part of the native build too
- **Only Safari gives the page.** Any other app shares a link or a text. The extension passes both on as they are, as its `URL` knows little and no update reaches it, and the app decides (`withoutPage()`). An address, also one at the end of a text with up to 150 characters before it, is a page to open: a title, or a line or two about it, which is then not kept. Any other text is stored as it is, with its first line as the title
- **The page of a link** is opened by `PageReader` in a WebView out of sight, which runs the same script in it. It reads once the page is whole: the WebView also says "loaded" whenever a page changes its address by itself. One picture that hangs keeps a page from ever being whole. So after 10 seconds 500 characters are enough, and after 20 any text, once `DOMContentLoaded` has come. That waits for the whole text and for the scripts of the page, which may write it: half a text, or what stands there meanwhile, would pass for the article. If one of these hangs, or the page writes itself anew and never ends that (`document.close()`), it is refused. A page that is still short then is read again each second, for 20 seconds if it is empty. What does not come within 30 seconds, or is refused, is said, with the advice to share it from Safari. The page is asked for as on a first visit (`incognito`), may open no other app and no device nearby, and gets no `alert()`, which would come up over Jiten: our patch to react-native-webview leaves that out for every page. It also passes on only text. Only the app's own share button can have a page opened so, no link of a website
- **What was read takes the place of the link in the file**, or the app would read the page anew when it starts afresh, and store it twice if it had changed. More than 2,000,000 characters are cut off, whatever brought them, and the user is told so. If something else is shared while a page is being read, or while something waits for the library, the user is told that the first was not saved
- If that fails, and in builds up to 27, `articleLink()` (`lib/share-extension/article-link.ts`) puts the article itself into the link, with up to 200,000 characters of text; the user is told if it was cut. expo-router decodes a link several times and reads it as a query again in between, so what is in it has to survive that
- `importArticle()` opens the copy already here if the address and text are the same. It stores the whole address of the picture, which a page can give without the site
- Of the articles that are not saved, `capUnsaved()` keeps the ten last used, as it does for books, however long ago that was. It runs as one is added. As the library opens, `capRemoved()` does the same for those that were taken out of a library, as a sync brings any number of them from other devices, and for no others: a preview is on this device alone. What `capRemoved()` drops stays on the other devices. Accepted: as a preview is added, one that was half read and is only here can go for books that other devices took out, if those were read later. It was not among the ten last used, which is what the page says, and a second order would need to note where each was taken out. Only saved ones sync
- The library has its Books/Articles switch on iOS, where articles are shared, and on any other platform once a sync has brought one
- The address of an article is kept, and opened with "Open", only if it is `http` or `https` (`webAddress()` in `lib/web-address.ts`). The same goes for its picture
- An article that came as a file is stored at once, as the person chose Jiten in the share sheet. With any other link `ArticleOffer` shows its title and site first, with "Import" and "Cancel". If unsaved articles have to make room, it names them, and only those go (`findPushedOutBy()`, and `mayGo` of `importArticle()`). If others would be next by then, there is one more than ten for a while
- `looksLikeSignInPage()` makes the app ask before it saves a page that has at most 500 characters and calls itself a sign-in page, in its title or, if it has none, its first line. On saved pages of December 2026 it found 25 of 29 sign-in pages that had text. Of 58 other pages it asked about one, a dictionary's page saying that it has no such entry; but only 12 of the 58 were that short, so how often it asks about a short article is not known. Three of the 4 missed pages do say what they are in `<title>`: two of them share another title (`og:title`), and one is in French. Those two, and the password field that all 4 have, are visible only to the script in the page, which needs a native build. Many sign-in pages are drawn by scripts, so how much text they have in a browser was not measured. The beginning of an article that ends in an offer to subscribe is saved as it is
- expo-router keeps `import-article` open and only changes its parameters if another article is shared meanwhile, so the screen starts afresh for each link. One that still waits for an answer or a write finishes without navigating

#### File import

- Uses `DocumentPicker` (native) or file input (web) for `.txt` files
- Reads the bytes with `decodeText()` (`lib/decode-text.ts`): UTF-8, Shift_JIS, EUC-JP, JIS or UTF-16. Without a byte order mark UTF-16 is known by its line ends, spaces, 、 and 。, so a few words without any are not. A file without text is refused, and so is one that is no text, such as a PDF, an RTF, an EPUB or a picture. Of a web page that was named `.txt` the text is taken, with its readings (`webPageFileToText()`)
- **A file in an old encoding of another language** reads as rare kanji and half-width letters. Nothing in such a file says what it is, so if it was read as Shift_JIS or EUC-JP and less than half of its letters are kana or kanji of primary school, the import shows the part where the first unusual letter is, and asks (`isUnusual()`, and `isGuess` of `decodeFile()`). Bytes that are no character there count as letters that are not (`unreadable`). It is no refusal, as a list of harder words or of names, and a text in half-width kana, are unusual too. Two old encodings that are all ASCII, HZ and ISO-2022-KR, are not noticed
- Saved as `raw_content` with `source: 'import'`. A file with the same name and text as a book already here opens that one (`addImported()` in `lib/saved-books.ts`)
- **The title** is the name of the file, in the composed letters that a Mac splits. A text of Aozora's is named by its first lines, with its author, as the reader takes the header off: `aozoraTitle()`, which goes by the legend of Aozora's notation or by its line at the end of a text without notation. It was right for 129 of 129 files of twelve authors. A subtitle belongs to the title, and so does the first of two authors, as nothing tells them apart; an original title, translators and editors are left out. A book that was imported under the name of its file before keeps that, and importing its file again still opens it
- **A book without its text** comes from a backup of before 28 December 2026, or from a sync that has not fetched it yet. Opening it says so, and where to get the text (`describeMissingText()`). Importing its file again gives it the text, and it keeps its place and the readings pinned in it (`findWithoutText()`). Another file can have the same name, so that goes by the length that was counted: the nearest within a tenth, or a book that was never opened, and none if two are as likely. With an account the cloud is asked first: if it has a text of that book, the book gets that one, as other devices have their place in it, and another edition becomes a book of its own. Without an answer only a text of the very same length is taken for the book's, and so for 本 (2).txt and a book 本, as that can be a browser's second download or another volume. What is left: if the cloud has no text, and two devices are given different editions of about the same length before either syncs, each keeps its own
- **The library is read from an index**, `idx_books_library`, which has every column it shows. Most of a book's row lies behind its text, and SQLite goes through the text to get there: 30 novels took over a second in a browser each time the library was opened. A column that the library is to show has to be in there too, which a test looks after

#### Personal ebook OCR import

Jiten imports plain text files. For users who lawfully access ebooks through browser-based readers, the separate [Personal Ebook OCR Exporter](https://github.com/TraderSamwise/personal-ebook-ocr-exporter) project can OCR visible pages into a local `.txt` file for personal reading workflows.

The OCR helper does not include books, extracted text, screenshots, credentials, or DRM-circumvention tools. It is not affiliated with any ebook retailer. Users are responsible for complying with copyright law, platform terms, and local law.

### Reader routing (`app/(tabs)/reader/`)

| Route             | Screen         | Purpose                                  |
| ----------------- | -------------- | ---------------------------------------- |
| `index`           | Library        | Book list with import/browse/delete      |
| `browse`          | Aozora search  | Search and download Aozora Bunko books   |
| `browse-syosetu`  | Syosetu search | Search and browse web novels             |
| `novel-syosetu`   | Chapter list   | Table of contents for a Syosetu novel    |
| `[bookId]`        | Reader         | Full-screen reading (headerShown: false) |
| `word/[id]`       | Word detail    | Dictionary entry from reader lookup      |
| `name/[id]`       | Name           | A name, how else its kanji are read      |
| `kanji/[literal]` | Kanji detail   | Kanji detail from reader lookup          |

### Deterministic swipe/card UI rule

For swipeable card, pager, carousel, or drawer content that is **not virtualized** and has a small, known number of visible items, do **not** implement the interaction as:

- one React subtree
- one selected index
- a gesture-driven translate
- then a state swap
- then a snap back to center

That model repeatedly causes one-frame flashes of the previous card/state after settle.

For deterministic swipe UI in this codebase, the required model is:

- the visible cards must have stable identity
- previous/current/next must be frozen payloads, not re-derived live during the swipe
- swiping must traverse stable nodes/cards, not mutate one card into another
- card-local UI must render from the frozen card payload, not from global selected state during the gesture
- if a reset/recenter boundary exists, the incoming card must bridge that boundary so the previous card can never reappear for one frame

If an implementation cannot satisfy those constraints, do not add swipe. Keep explicit tap controls instead.

### Platform split (`components/ReaderView.{native,web}.tsx`)

- **Native**: Wraps `react-native-webview` WebView
- **Web**: Creates sandboxed iframe, injects `ReactNativeWebView` shim so the same `postMessage` bridge works on both platforms
- Both expose `ReaderViewRef` with `postMessage()` for the parent `[bookId].tsx` screen to communicate with the reader JS

## Navigation

The app uses Expo Router with a **tab navigator** containing 4 tabs (Dictionary, Lists, Reader, Settings), each with its own **stack navigator**. This gives per-tab navigation history — switching tabs preserves each tab's position.

### Cross-tab navigation problem

Shared screens (kanji detail, word detail) exist under multiple tabs so that navigation stays within the current tab's stack. Without this, navigating from Lists to a kanji detail would switch to the Dictionary tab, and back would go to Dictionary root instead of the list.

### `useTabRouter()` — tab-aware navigation for shared screens

`lib/navigation.ts` exports `useTabRouter()` which provides `pushKanji(literal)` and `pushWord(id)` methods. These auto-detect the current tab and build the correct path (e.g., `/lists/kanji/X` when in the Lists tab).

**When adding a new shared screen:**

1. Create the route file under each tab that needs it (tiny wrapper rendering the shared component)
2. Register it in each tab's `_layout.tsx`
3. Add a method to `useTabRouter()` in `lib/navigation.ts`
4. Use that method instead of `router.push()` with a hardcoded path

Use `router.push()` directly only for intentional cross-tab navigation (e.g., radical search always goes to Dictionary).

### Back button handling

- **Lists and Reader tabs**: `SafeBackButton` is set as the default `headerLeft` in each tab's `_layout.tsx` via `screenOptions`. All non-index screens get a back button automatically — no per-screen code needed.
- **Dictionary tab**: Uses a fully custom `DictionaryHeader` component (search bar, mode toggle) which handles its own back button via `useSafeGoBack("/dictionary")`.
- **Fullscreen screens** (study, typing-game, context-game, fill-blank, connect-game, stats, marked-for-review): Have `headerShown: false` and implement their own back button using `useSafeGoBack()` directly.

### Web navigation: back button and browser history

Expo Router syncs React Navigation state to browser history via `useLinking.js`. On web, this creates three problems:

1. **In-app back buttons cross tabs**: `router.back()` calls `window.history.go(-1)` which follows linear browser history. If the previous history entry was a tab switch, back escapes to a different tab.
2. **Browser back can exit the SPA**: If browser back goes past the initial history entry, the browser navigates away from the app entirely.
3. **Browser forward/back restores stale state**: expo-router keeps the navigation state of each history entry. After a navigation that replaced a page, an older entry can hold a state that no longer matches the current navigation tree, and restoring it reloaded the whole page.

#### How it's solved

**The browser's buttons** (`lib/browser-history.ts`): a `popstate` listener comes before expo-router's and stops the event, so no stored state is restored (problem 3). It is added as the module loads, with the root layout, since expo-router adds its own in an effect. The order is what counts: Chrome calls the listeners of `window` in the order they were added and ignores `capture` there, while jsdom calls those with `capture` first. `components/BrowserHistory.tsx` only hands it the router. The listener opens the address that the browser has moved to:

- Back to a page that is still in the open tab's stack (`pagesAbove()`) pops the pages above it, so it is as it was left. So does back from the sign-up to the sign-in, which are in the stack around the tabs.
- A step to the page that is open goes on by one more. On a switch between tabs expo-router may write the address over the entry of the tab that was left, instead of adding one, and then two entries next to each other are of the same page. Such a step never goes onto the exit guard, nor on among the entries from before a reload, whose numbers are not known.
- Forward within the open tab, or from the sign-in to the sign-up, pushes the page, so that the one below stays.
- Anything else, such as a page in another tab or one that is gone, is opened with `router.replace()`.

expo-router answers each of these by moving the browser, which has moved already. So the module stands between the two: it numbers the history entries, and `history.go()` and `pushState()` leave the browser where it is when they are the answer to a step of the user's.

An event of the app's own step is left alone. `useSafeGoBack` pops a page, and expo-router then calls `history.go()`. The browser can land on an entry with another address, which expo-router corrects right after. Opening that address would lose what is on the page, such as a study session. Such a step never goes further back than the first entry of the app.

**The exit guard** (problem 2) is a copy of the first entry, below it. The first step back too many lands there and changes nothing. The next one leaves the app.

**In-app back buttons** (`useSafeGoBack` in `lib/navigation.ts`): on web, never `router.back()` (problem 1). They pop the page off the stack of the open tab, so the page below keeps its state. From the first page of a stack, such as one opened by a link or a reload, they replace it with the `fallback`. Below the sign-in, opened by its address, are tabs that nobody has opened. expo-router keeps no state of them and would give the address of another tab after a pop, so there they use `router.dismissTo()`.

**A search in the address** (`hooks/useSearchInAddress.ts`): pages below another one and in other tabs stay mounted, and `router.setParams()` writes to whichever page is open. The hook writes `q` with the page's own navigation, and only while it is open: the listener finds a page by its address, which has to match its history entry. The other way, it hands the page the words of a link, also of one that comes while the page is open: a link gives the route a new `params` object where the hook has not. The dictionary then searches for words, whatever its mode was. The objects that it has seen are kept beside the pages, which are made anew for another account. In a browser, the words that the page had last in its address are no link either, so a search for kanji stays as the browser comes back to it. Other words are, so Back and Forward show what was searched for at an entry. The server gets the words when such an address is loaded, as the privacy policy says. Behind a `#` it would not, but expo-router writes that part without encoding it, and the browser loads nothing when a bookmark changes only that part, so the listener would have to open the search.

**The dictionary's header** shows the arrow on every page but the start page, and there too when it was opened above another page, as the search by component is from a kanji's page.

**Tap the open tab to go to its first page**: the stacks do this by themselves (`popToTop`). `app/(tabs)/_layout.tsx` only adds the case of a stack that a link opened without its `index` page.

`test/web-navigation.test.ts` runs all of this on the real expo-router, layouts and buttons in jsdom, over stub pages, with `popstate` listeners called in Chrome's order.

#### Rules for navigation on web

- **NEVER use `router.back()`** in any component. Use `useSafeGoBack(fallback)`, or `router.dismissTo(page)` to go back to a certain page
- Use `router.push()` for forward navigation (pushes to both stack and browser history)
- Use `router.replace()` for redirects that shouldn't add history entries. It mounts the page anew
- Keep a search in the address with `useSearchInAddress()`, never with `router.setParams()`
- From a screen that more than one tab has, open words and kanji with `useTabRouter()`, which stays in the tab

### Key files

| File                              | Purpose                                                                    |
| --------------------------------- | -------------------------------------------------------------------------- |
| `lib/navigation.ts`               | `useSafeGoBack()`, `SafeBackButton`, `useTabRouter()`                      |
| `lib/browser-history.ts`          | The browser's back and forward buttons, and the exit guard                 |
| `app/(tabs)/_layout.tsx`          | Tabs config: `backBehavior="history"`, `freezeOnBlur`, tap on the open tab |
| `app/(tabs)/lists/_layout.tsx`    | Lists stack with automatic `SafeBackButton`                                |
| `app/(tabs)/reader/_layout.tsx`   | Reader stack with automatic `SafeBackButton`                               |
| `components/DictionaryHeader.tsx` | Custom dictionary header with search + back button                         |
| `components/ResultList.tsx`       | List of what a search found                                                |

## Widths on a tablet

The website is at most 960 wide, the app on an iPad as wide as the window. From 744 on, an iPad mini held upright, most pages get no wider than they can be read (`COLUMN_WIDTHS` in `lib/use-container-width.ts`):

- **500:** dialogs, signing in, the sheet for a reading, and the pages before and after a game
- **700:** settings, those of the reader too, and statistics
- **800:** words, also in the popup of a book, kanji, search results, lists, the library and the steps of a course, but for the one to draw in

Below 744, on phones and in most parts of a split screen, no page is limited, and a dialog only on the website. Headers and tabs are as wide as the window, and a book, a flashcard and the field of a game take the room there is. So do the pages of a start that failed, which nobody has limited yet. A page asks for its padding with `useSidePadding()`, where `"px-4"` stands for what that class is on phones, 14 and not 16, and puts it on the content of what scrolls, so that the margins scroll too. A dialog or the sheet for signing in is narrower than the window, so there it is a `maxWidth`.

**Room for the keyboard** is made by React Native's `KeyboardAvoidingView` with `behavior="padding"`, on Android too: "height" goes by the first layout, and never settles on Android once the window was turned to a higher one. It measures from the top of the screen it is in. So a page that begins at the top of the window, with a header of its own, needs no offset, and with one it would leave that much above the keyboard. Only the sign-in has one on iOS, where it is a sheet that begins lower.

**In a low window**, as an iPad lets one make, a flashcard is the part that gives way: it asks for 400 and shrinks, and its buttons do not. The back scrolls from its top where it is higher than the card, as with a long meaning or large text, and is in the middle of it otherwise. A meaning that was asked has as many lines there as fit, so that the answer stays in view below it (`linesOfMeaning()` in `lib/card-faces.ts`), unless the card has a story, as nobody knows how long that is. As the answer it is whole, and so is a keyword. The start page of a game scrolls. On an iPad and in a window as wide as one, the card and its buttons also make room for the keyboard, by padding as the other behavior of `KeyboardAvoidingView` never settles on Android once the window was turned, which there covers the field of a typed card when it is held sideways. That has yet to be seen on a device.

No test lays anything out. `scripts/walk-sizes.mjs` opens the pages in WebKit at the sizes of iPads and split screens, and fails if the texts and fields of a page are together wider than its column, if one sticks out of its box, or if the wheel cannot bring a button into a window of 600 by 480. It opens the pages that it lists, and none that needs an account, a course or the network. It says at its top how to run it.

## Classes on components from packages

On the website NativeWind gives `className` only to the components it knows: those of React Native, `SafeAreaView` of `react-native-safe-area-context` and the icons in `lib/icons.ts`. Any other, such as `Animated.View` or the `ScrollView` of `react-native-gesture-handler`, drops its classes there without a word. Phones show those of these two, as Metro builds them there from their source with the JSX of the app, but not those of a package that comes compiled. So put the classes on a plain `View` around or inside it, and only `style` on the component itself. `Link` of Expo Router takes classes on its own.

## Virtualized Lists (FlashList)

**Always use `@shopify/flash-list` instead of React Native's `FlatList` or `SectionList`.** FlatList has cell recycling bugs with NativeWind where items render as empty shells after re-renders. FlashList handles recycling correctly and is used throughout the app (dictionary, lists, browse screens).

FlashList wraps RecyclerListView, which uses `useLayoutEffect` internally for cell measurement and viewport management. This creates a **critical pitfall on web** that must be understood.

### The layout effect feedback loop

FlashList's internal layout effects can trigger `onEndReached` during the React layout/commit phase (not just from user scrolling). If `onEndReached` calls a function that does `setState` (e.g., adding more items), FlashList re-renders and its layout effects fire again, creating a loop:

```
FlashList layout effect → onEndReached → loadMore → setItems
    → FlashList re-render → layout effect → onEndReached → ...
    → "Maximum update depth exceeded"
```

This is especially likely when:

- Restoring a large number of items from cache (hundreds at once)
- Programmatically scrolling to a deep offset (`scrollToOffset`)
- `estimatedItemSize` is missing or inaccurate (forces more dynamic measurement)

### Results of a search start at the top

FlashList keeps the row in place that is on top of the screen when rows come in above it (`maintainVisibleContentPosition`, on by default), on phones and on the web. For the results of another search that is wrong: 大阪 came in above 大坂, unseen, and the list seemed to be the old one. So the lists of kanji, names and counters are a `ResultList`, which switches it off and starts at the top once other results are there. The list of words, a `SectionList`, does the same with `useStartAtTop()`.

### Rules for FlashList on web

1. **Do NOT use `onEndReached` for pagination on web.** Instead, handle pagination in the `onScroll` handler by checking `distanceFromEnd` manually. Scroll events come from user interaction, not layout effects, breaking the feedback loop:

   ```tsx
   onEndReached={Platform.OS === "web" ? undefined : loadMore}
   onScroll={Platform.OS === "web" ? handleScroll : undefined}
   ```

2. **Always provide `estimatedItemSize`.** Measure your actual item height (inspect in devtools) and set it accurately. This reduces FlashList's dynamic measurement work.

3. **Never call `setState` (React or Zustand) inside a `setItems` updater.** Move side effects to a separate `useEffect` that runs after render, outside the layout phase.

4. **Use a ref for reentrancy guards**, not state. React batches state updates, so a `loadingMore` state variable can't prevent multiple `onEndReached` calls within the same render cycle:

   ```tsx
   const loadingMoreRef = useRef(false);
   // In loadMore:
   if (loadingMoreRef.current) return;
   loadingMoreRef.current = true;
   // ... async work ...
   loadingMoreRef.current = false;
   ```

5. **Cache mutations must avoid Zustand `set()`.** When updating scroll cache during scroll or inside state updaters, mutate the cached object directly instead of calling store actions that trigger `set()`.

### Web scroll position cache (`stores/lists.ts`)

On web, `router.replace()` unmounts the list screen on back navigation. To preserve scroll position, the list detail screen uses a write-through Zustand cache:

- **During usage:** `onScroll` writes `contentOffset.y` to cache (direct mutation). After each `setItems`, a `useEffect` syncs items to cache.
- **On remount:** `loadEntries()` checks cache first. If hit, hydrates items + refs from cache, skips DB query, and restores scroll position via `scrollToOffset`.
- **Staleness check:** `loadEntriesFresh(true)` runs on remount, on focus and after a sync, on every platform. It reads all of the list's rows, changes nothing if they are the ones showing, and otherwise reloads as many as were. No date or count will do instead: a sync writes rows with the dates they had elsewhere. The cache also notes its dictionary, as a new one can have words the last one lacked.
- **In-memory only:** Lost on full page refresh (acceptable — user starts from top).

### Key files

| File                        | Purpose                                                   |
| --------------------------- | --------------------------------------------------------- |
| `app/(tabs)/lists/[id].tsx` | List detail with FlashList pagination + scroll cache      |
| `stores/lists.ts`           | `ListScrollCache` type + `scrollCache` map in lists store |

## Dictionary search and conjugated words

`searchDictionary()` in `db/search.ts` matches the query as typed (exact, then prefix) and adds the words it could be a conjugation of: 食べました finds 食べる, 行った finds 行く and 行う. The rules, the part-of-speech check and the batched lookup are the reader's (`deinflect`, `entryAdmitsInflection`, `lookupExactJapaneseMany`), so a form missing from the rule table is missing in both places.

- Common dictionary forms rank below exact matches and above prefix matches: 言った is 言う before 言ったって, but した is 下 before する. Rare ones stay among the prefix matches. Of several forms the one that takes the fewest conjugation rules comes first: 続けた is 続ける before 続く.
- Romaji is converted to kana and treated the same way, but only when the query matches nothing in English, so an English search is never changed by a form. "zu" and "ji" are tried as づ and ぢ too.
- A word that romaji finds both by its reading and by an English meaning, as 琴 for "koto", stays below a commoner word with that reading (`belowCommonerReadings()`).
- Equally good matches come in the order of how common the words are, `entries.frequency`. With a dictionary before version 32 the JLPT level stands in for it. `frequencyOf()` is the SQL for it, and `weighSpellings()` corrects it for words spelled exactly as typed and for dictionary forms: は is the particle before it is 歯, and カツ the cutlet before 勝つ. Read [dictionary-search-decisions.md](dictionary-search-decisions.md) before changing the order: it has the numbers, the accepted losses and what was rejected. Those of the frequency are in [reader-lookup-decisions.md](reader-lookup-decisions.md#how-common-a-word-is-and-no-longer-how-easy).

## Kanji search

`searchKanjiAsync()` in `db/kanji-search.ts` lists the kanji with that meaning, then those with that reading. A reading may be typed in hiragana, katakana or romaji, whole (たべる for 食) or only up to the okurigana (た), whole readings first. Katakana puts on-readings first.

Two faults of the kanji data are corrected as it is read, in the app, so that the dictionary files already on devices are right too. Nothing corrects them in the build; the files keep the rows of their sources.

- **Stand-ins of KRADFILE** (`db/kradfile-parts.ts`). `kanji_radicals` has a whole kanji where KRADFILE had no character for a part: 汁 for 氵, 化 for 亻. Components, "Used as Component in", the radical picker and the search by radicals all go through this file and speak of the parts. KRADFILE does not mark the kanji that have the whole stand-in in them, as 花 has 化, so the file lists 86 of them, after the CJKVI ideographic description sequences.
  - KanjiVG names the same part in 43. Another 42, all rare, are not in KanjiVG and rest on one source. It does not name 買 in 賣, which is listed all the same.
  - Left out, though it could be seen otherwise: 常, 堂, 賞, 党 and others with the top of 尚 in a changed shape, which KanjiVG calls a variant of 尚; and 瀆, 黷 and seven rare kanji with 賣 (so 買) in some countries, but not in the Japanese form.
- **"Please consult book."** (`primitivesFromRows()` in `db/kanji-search.ts`). The RTK app's data has this as a keyword where only the book has the parts.

## List Search

The list detail screen (`app/(tabs)/lists/[id].tsx`) supports searching within a list. Search queries persist via `?q=` URL param so they survive navigation.

### Cross-database search workaround

The dictionary and the user's data are separate databases, which cannot be joined. So `searchListEntries()` in `db/search.ts` gives the ids of the list to a normal dictionary search and keeps what is in the list.

- **Spelling, in kana, kanji or romaji:** finds every word of the list that begins with the query. One kana begins thousands of words, more than the search looks at, so in that case `matchPrefixes()` asks a second time for those of the list alone.
- **Meaning:** finds every word of the list too. The English search looks at the 1,000 to 2,000 most common matches of the dictionary, and where that limit cuts some off, `matchGlosses()` is asked a second time in the same way.

Kanji entries in lists are searched separately via simple literal/meaning matching since kanji lists are small.

## Built-in lists

The JLPT, school grade and RTK lists are made on the device from its dictionary, by `seedDefaultListsIfNeeded()`, the RTK ones only with [the course](#without-the-course-rtk) and as soon as it is there. That is 72 lists with 28,000 words: about 0.7 s in the SQLite worker on a Mac. So it is not part of the start, but waits until a page needs them:

- **The Lists page** calls `useBuiltInLists()`. It says that there are no lists only once that hook is ready. It shows them in `inLearningOrder()`, N5 first, and unfolded for a user without a list of their own
- **A page of one list** is wrapped in `withBuiltInLists()`. If the id in its address is of a built-in list, the page is not drawn before the lists are complete, since a link can be the first thing opened. If the making fails, a list that has words opens all the same. Wrap a new page that takes a list id as well.

The lists of one kind are written in one transaction with their flag, so a failure or a page closed halfway leaves what was there. It takes few statements, and the dictionary is asked for all lists of a kind at once: on web each statement goes to the worker and back several times, and on a first visit, with the page busy with its downloads, 400 of them one after another took 8 to 13 s. The small dictionary has all it needs, so it does not wait for the full one.

Pages that ask at the same time take turns, and the later ones find the lists made. That is looked up once per start, in about 25 ms, and kept in `stores/built-in-lists.ts`. Whatever clears the seeding flags calls `forgetBuiltInLists()`, and the Lists page or the next page of a list makes them anew. A page of a list that is open already does so only if the lists themselves were deleted: a refresh from the cloud leaves their words, and the page would give way to "Preparing" meanwhile, with the study session in it. A failure is shown with a way to try again. A single list with `deleted_at` stays deleted.

**The words of a list keep their order.** The place in a list is a number of words, and a new dictionary can have them in another order. So where a list is made that has words already, as after a refresh from the cloud, they stay as they are, with their ids, and only the missing ones are added, at the end. A restored backup that brings the place brings its order with it (`takeOrderOfFile()`), and words that the file lacks come last. If the place here is the newer one, the order here stays too, and what only the file has goes to the end. New cards are asked in the order in which they were made, and a session makes those that a list lacks. So a restore brings no cards without progress for these lists, and drops those made here where it takes the order of the file. Lessons of the course are left out of that, as a session does not complete them. A lesson of the course that was not begun here is filled anew, as the Learn page can have put some of its kanji in it before. Without this, somebody who had studied 100 words of a list met 90 of them again after a refresh with the words in the opposite order, and 90 others were passed over (`lib/list-order.test.ts`). A list that was deleted with all others goes by the dictionary.

**What the user has changed in them syncs, their words do not** (`db/built-in-lists.ts`). Each list that was changed has one row in `built_in_lists`, a table of its own: the settings as JSON, the place, and the words up to the place.

- **The words up to the place** say what the number means. Another dictionary can have them in another order, so the device that takes the row puts them first (`putWordsFirst()`), adds those it lacks, and keeps its own order for the rest. So nothing is asked again or passed over, whichever dictionary a device has. They are 8 bytes for each word and 6 for each kanji: 2.4 KB at place 300, 85 KB at the end of N1, at most 1.2 KB for a school grade. The row is sent whole with each sync that has a new place.
- **Why a table of its own.** Builds before the compare, the last of them Build 25, take every newer row of `lists`. They would put the place over one that they never sent, in another order of the words. No older build knows this table, so none reads it.
- **Before each sync** `mergeBuiltInLists()` looks what the cloud has of the lists that were changed here since it was last seen to have them, and writes the rows for the push, place and words in one statement. A list counts as changed once its `updated_at` is another than its `created_at`. If nothing was changed it asks for nothing and writes nothing. After a pull, and once the lists are made, `takeListsOfCloud()` takes over what has come.
- **If both sides were changed** and neither knew of the other, the words of both count as studied, those of the larger place first, and each setting is as the device has it that changed it. So the place can be larger than either was: 30 words on one and 20 others on the other are 50. Where both have the same order, those of the smaller place are among the others, and the larger place stays. If both changed the same setting, it is as on the device where the list was changed last. That is so for the first exchange of two devices, for one that was offline, for a sync that broke off, and for an answer given during one. `sync_meta` has the versions in the cloud that a list here goes back to (`built_in_known:<id>`), and any other version there is from a device that did not know. If the other device did know, its row is taken as it is, also with a smaller place, as when a list starts over. That is so too if [the answer to its last push was lost](#an-answer-that-was-lost).
- **What was changed** is what differs from the version that both go back to, or from a new list if that is not known (`mergeSettings()`). The date does not say it, as studying moves it too, and the setup before the first session saves the settings as they are. `sync_meta` keeps the settings of that version and of those sent since (`built_in_versions:<id>`), as their row here is written over by the next change, which may not get to the cloud, and by a download. What the other device has from one of those it did not change either, as a push can arrive late. So then this device's value stays if the other one chooses the very value that was in it, or goes back from it to the one before, even if that was later. Two devices that merge the same row of a third give theirs the same date, so a version that is known by its date is merged all the same if it has another place, other words or other settings (`isOther()`). Of the words only a number made from them is kept (`markOf()`). The two sides of a card go together, and so do speaking, typing and the cloze, as only one of them can be on. Somebody who sets a list back to those of a new one, before the two devices have ever told each other of it, gets the other device's.
- **After some time on an older build**, as when an update is withdrawn and comes again, the device does not know what the cloud has of these lists: the older build notes the cloud's version as seen without a look at this table. So `built_in_lists_at_version` is noted beside `compared_at_version` only by builds that know the table, and where the two differ the next sync compares. Who starts a list over on that device before this sync gets the larger place back, as above, and Delete Data on the older build does not get to the other devices.
- **The rows are of one account.** Builds that do not know the table leave it as it is when the data gets another owner, and an old tab of the website can do the same. So `sync_meta` says whose the rows are (`built_in_lists_of`), and without that, or if it is not the owner of the data, they are dropped before anything reads or sends them, and before a download adds to them (`dropRowsOfOthers()`). The next compare brings back what the cloud has. **Any new table with data of an account needs such a note**: no older build clears it. The builds up to OTA 47 clear all other tables, and of `app_flags` and `sync_meta` all that is of an account.
- **A setting that this device has no column for**, as one that it had no room to add or one of a newer build, is passed on as the cloud has it. The place and the other settings go as always. Once the column is there it holds the default, which nobody chose, so before the next exchange it gets what the cloud had (`fillNewSettings()`, by the note `built_in_settings_had`). The same goes for a setting that a later build adds.
- **A new setting of a list** (a column of `lists`) is not done with the migration. `db/built-in-lists.test.ts` fails until it is added there, as a reminder of this (JTN-332):
  1. Put it into `DEFAULTS` in `db/built-in-lists.ts` with the default of the column, and into `TOGETHER` if it is chosen along with others. Without that it stays on one device. If it is no setting, as the name or a date, only the test has to know it.
  2. **A phone that comes straight from OTA 48** has no note `built_in_settings_had`. `fillNewSettings()` then takes every setting for one that it had, so the default is sent with the next word studied, over what another device chose. Have a missing note stand for the 14 settings that there were without the new one.
  3. **A phone whose update was withdrawn and came again** still has the column, with the value from before. Only a default is filled, so an older choice is sent over a later one from another device. Fill any value, if the note says that the setting was not known at the last sync. What was chosen here between the update and the first sync gives way then, and the test "keeps what is chosen here once it is added" has to say so.
  4. Write a test for each of the two beside "has what was chosen elsewhere once it is added", with the note deleted, and with a value other than the default put back.
- **Not covered: two uploads in the same moment**, or one that arrives late. A device looks what the cloud has and then sends its row, and if another device sends one in between, the cloud keeps the row with the later date as a whole. Then a setting, or the words up to the place, are lost, and have to be chosen or studied again. The shortest case: one device changes the number of new words, another studies three words after that, both sync at once, and the number is the old one again. If the first one studies and the other then changes the number, the three words can be lost. OTA 48 and earlier builds do the same, and keep only the larger place if two devices studied. Until the cloud began to note [what it took](#an-answer-that-was-lost), a change whose answer was lost was sent a second time, which could save it by chance. The shortest case of that: one device studies two words, the answer is lost, and a device on OTA 48 that has not heard of it has studied three others and syncs. Then only those three count.
- **If the cloud loses its rows** while several devices are in use, a smaller place can win: the device that sends first may be one that has not heard of the larger one. Not if [the whole database was lost](#a-cloud-that-was-lost), which every device on this build notices.
- **A merged row** is dated after both, by 1 ms and one for each word up to the place. So it does not win over what a third device has changed since, and of two devices that merge the same row at once the one with the larger place has the later date. An answer or a setting in the very millisecond of that date is dated 1 ms later (`dateOfChange()`), or it would count as sent. Not covered is Delete Data in that very millisecond: the other devices keep the list as it was.
- **Delete Data** marks the rows deleted (`noteDeletedLists()`). The lists themselves are made anew at once, so nothing in `lists` would tell of it. On every device they stay, with the place at the beginning again and the settings that they have there; a new device has them with the settings of a new list. What is studied or restored from a backup after that is dated after the deletion, whatever the clock says.
- **Only on the device** are the words to ask again, as for any [list studied in order](#sequential-lists-libstudy-placets).

**A word list begins with the most useful words.** Since version 31 the dictionary has a place for each word, `entries.list_rank`, which the JLPT word lists and the sort "Frequency" of every list go by. Before, `priority` ordered them, which only says how short a word is: N5 began with ページ, 一, 右, 雨, 駅 and 横. A dictionary without the column, on the website too, still does that, and there is no migration for a phone. `setListRanks()` in `scripts/lib/word-order.ts` counts through all levels, the easiest first, and within a level:

- **By two rankings**, that of `data/jlpt-words.csv`, mostly of novels, and how often Tatoeba's index has the word (the column `tatoeba` of `data/word-frequency.csv`), which counts double. A word that Tatoeba lacks, mostly in N1, goes by the first.
- **Words that are learned together stand together**, in their own order, where the first of them would be: この to どの, これ to どれ and ここ to どこ. What every beginner needs does not wait for that, so a set can have a latest place: in N5 21 for the greetings, 101 for the numbers, 151 for the days of the week and 201 for the months, and in N4 101 for more greetings. To JMdict ありがとうございます is an expression in kana like ことができる, and would be at the end otherwise. These are in `data/word-sets.csv`, each with its reason.
- **What is only grammar comes last in its level**, by its part of speech (`readGrammar()`): particles, auxiliaries, and expressions written in kana, as ことができる, or that end in いい, as 方がいい. Expressions that JMdict also calls an adverb, a noun or an interjection stay, as もうすぐ and すみません. So a few go to the end that are more than grammar, as それから and そうですね in N5, やってくる, これから and どうしたの in N4, and うまくいく and 心地よい in N3.

A list that is made already gets this order once (`orderUntouchedLists()`), if nobody has begun it: no place in it, no card with progress, no settings, and no word taken out or added. Every other keeps its order, as above. A word that has another level now stays in the list, behind the others. Cards that nobody has answered go, and the next session makes them anew in this order.

**What the user studies in a JLPT list stays in it.** The levels of words and kanji change with the dictionary, so a device can make a list without a word that has its card there, from another device or from before. `addStudiedWords()` (`lib/studied-words.ts`) adds such words at the end of the ten JLPT lists. Reviews go by the cards and would ask the word all the same, but the page of the list, the games and the numbers go by its words.

- **When.** Each time the lists are looked up as made, so once per start, and in a sync as soon as it has brought cards, also if it then breaks off. Both are needed, as the lists do not wait for a sync: with the Lists page open at the first sign-in, or as the device is refreshed from the cloud, they are made before the cards are there, and lists from before the first sign-in are not made again.
- **Only a card with progress counts**, in FSRS or in the simple mode. A word studied only in the mode that the list does not use now is a new one there, as it was in sessions before, and is counted so. The first session of a list gives every word of it a card, and earlier builds sent those too. By them a short list would get all words of a longer one from another device.
- **Only at the end, and without a new date of the list**, so the place in it stays. A finished list that is studied in order is not finished any more then, and asks the added words. A word is added once, also by two at a time: one statement looks and writes.
- **Not** a word that the dictionary on the device lacks, one that has a removed row there, or any word to a list that has none yet, which would then pass for made. Nor while a step of an update has yet to run, as one of them gives the words their positions.
- **Cost.** With 5,000 cards in the N1 list of 10,300 words 30 ms if nothing is missing, and 190 ms to add 1,000 words.

## List files

`lib/list-transfer.ts` writes a list to a `.jiten` file (JSON) and reads it back: its words in order, its card settings, and optionally its study progress. Removed words stay in the database as deleted rows, so every query here needs `deleted_at IS NULL`.

- A field added to the format is optional, since older builds read newer files and the other way round. A new list setting has to be added here by hand.
- People edit these files. `parseListImport()` says what is wrong with a file, and where a backup belongs. It refuses one with an entry it cannot read, and takes a word listed twice once.
- Progress with a value that is none, such as a due date that cannot be read, is left out word by word, and the import says of how many words. What a schedule can do without gets what a new card has, and dates are stored as the app writes them, since queries compare them as text. Reviews that cannot be read go without a word. A place beyond the list, or that is no number, becomes the end or the beginning.
- Words are stored by dictionary id. One that this device's dictionary lacks is imported, and shown once the full dictionary arrives. Until then the page of the list says how many it does not show (`countMissing()`), with the small dictionary also that more words are to come, as a search does.

## Kanji notes

`user_kanji_notes` holds a kanji's story and the user's own keyword in one row, and one kanji can be open on several pages. So `useKanjiMnemonic()` writes only the column that was edited, writes nothing if it already says that, and rejects if the text was not stored. The story and keyword fields stay open until it is, and take no typing meanwhile: a save waits while a restore, a list import or a part of a sync is stored, and the Learn page moves on after it.

## Web Layout and Header System

On web, the app is capped at 960px content width (centered) with a full-bleed navbar backdrop behind the tab bar. This requires special handling for headers, layout dimensions, and screens that manage their own headers.

### How the web backdrop works

The tab bar renders at the top of the viewport via Expo Router's tab navigator. The names of the tabs stand beside their signs. In a window that is narrower than 768px and upright they are under them, and the signs are smaller, so that the bar has the same height everywhere. A CSS `::before` pseudo-element on `body.has-navbar` provides a full-width colored backdrop (137px tall) with a bottom border, so the gray/black bar extends edge-to-edge even though content is centered. The `has-navbar` class is toggled in `app/(tabs)/_layout.tsx` when the tab layout mounts/unmounts.

The backdrop colors are centralized in `lib/navigation.ts` as `WEB_BACKDROP_COLORS` (light: `rgb(242, 242, 242)`, dark: `rgb(1, 1, 1)`) and must match `global.css`.

### Three header categories

**1. Stack-managed headers** (most screens) — Expo Router's default `<Stack.Screen>` headers. On web, these get `headerStyle: { backgroundColor: "transparent" }` via `webHeaderStyle` from `lib/navigation.ts`, so the CSS backdrop shows through. No per-screen code needed.

**2. Custom React Nav header** (`DictionaryHeader`) — A custom header component passed to the stack navigator. Manages its own padding and backdrop color.

**3. `headerShown: false` screens** (study, typing-game, context-game, fill-blank, connect-game, reader) — These render their own header inline. They need explicit backdrop colors and top padding to align with the CSS backdrop. Use the `CustomHeaderScreen` system (see below).

### `CustomHeaderScreen` system (`components/CustomHeaderScreen.tsx`)

Reusable components for screens with `headerShown: false`:

| Export                    | Purpose                                                                                                                                                                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useWebBackdrop(webTop?)` | Hook returning `{ webBgStyle, topPadding, insets, isDark }`. On web, computes backdrop background color and `paddingTop` (default `WEB_CUSTOM_HEADER_TOP = 7`). On native, uses safe area insets.                                            |
| `CustomHeaderScreen`      | `forwardRef` wrapper — applies `flex-1 bg-background` + backdrop styling. Accepts `webTop`, `style`, `className`, `onTouchStart`. Use this as the outermost container for `headerShown: false` screens.                                      |
| `HeaderPlaceholder`       | Renders an invisible spacer matching the real header height, with backdrop color and bottom border on web. Used during loading/shell states so the screen doesn't flash headerless. Props: `py` (`"py-2"` or `"py-3"`), `spacerHeight` (px). |
| `NavigatingOverlay`       | Full-screen overlay with `HeaderPlaceholder` + centered spinner. Shown when navigating away (exit animation). Props: `visible`, `py`, `spacerHeight`, `webTop`.                                                                              |

**Header height conventions:**

- Games (typing, context, fill-blank, connect): `py-3` + 32px spacer (matches `py-3` + 24px icon + `p-1` padding)
- Study/flashcards: `py-2` + 40px spacer (matches `py-2` + larger header content)
- Reader: uses `webTop={15}` (unique larger spacing)

**Adding a new `headerShown: false` screen:**

```tsx
import {
  CustomHeaderScreen,
  NavigatingOverlay,
  useWebBackdrop,
} from "@/components/CustomHeaderScreen";

export default function MyScreen() {
  const { webBgStyle } = useWebBackdrop();
  const [navigating, setNavigating] = useState(false);

  return (
    <CustomHeaderScreen>
      {/* Your header */}
      <View className="flex-row items-center px-4 py-3 border-b border-border" style={webBgStyle}>
        {/* header content */}
      </View>
      {/* Screen content */}
      {/* ... */}
      <NavigatingOverlay visible={navigating} />
    </CustomHeaderScreen>
  );
}
```

### Container width (`lib/use-container-width.ts`)

`useContainerWidth()` returns `Math.min(windowWidth, 960)` on web, raw `windowWidth` on native. Use this instead of `useWindowDimensions().width` for layout calculations (card sizes, game field dimensions, etc.) so elements don't overflow the centered content area on wide screens.

### Dialogs (`components/ui/dialog.tsx`)

A dialog in the middle of the window is a `Dialog`. It is never taller than the window: its content scrolls between the title and what it gets as `actions`, which stay in view. On web it is at most 500px wide.

- **The background is beside the content, never around it.** A `Pressable` is one accessibility element, and iOS does not offer what is inside one: VoiceOver would read the whole dialog as one button that closes it. A dialog that is placed otherwise (`FuriganaPinSheet`, `BookmarkPopover`, the menus of a list and of the study screen) uses `DialogBackground` in its own `Modal`, with `z-10` on its content.
- **Escape and the focus trap on web are those of react-native-web's `Modal`.** It gives the first focus to the first element that takes it, also one with a `tabindex` of -1. So the title comes first and has one, and the background comes last and has none. Chrome also lets a part that scrolls take the focus, so the title stands before that and not in it.
- **The menu of a list has gone before its entries act**, in `onDismiss`, as some open a dialog. iOS can fail to present one while another is being dismissed, and on web the focus first goes back to the menu's button, where that dialog then returns it. Android never calls `onDismiss`, so there they act at once.
- **The menu of the study screen** goes on web in the same step as the dialog comes, which gives the focus back to the gear too. On iOS that screen has an action sheet instead.
- **A dialog with a field to type in** has `hasField`: it then moves up as a whole on a phone, or the keyboard would cover its buttons. Not one that is all but as tall as the window, such as the flashcard settings, whose content scrolls instead.
- Only where no button closes the dialog is the background offered to a keyboard and a screen reader, as "Close".

`components/dialogs.test.tsx` holds the dialogs that are components of their own to this, and to a name and a role for each of their controls; add a new one to its list. `test/study-keys.test.ts` looks at the name, the first focus and the background of the two that are part of the study screen, and `test/list-menu.test.tsx` at the menu of a list. jsdom has no layout, so look at a small window (1366x650, 375x667) after a change to the styles.

### Key files

| File                                | Purpose                                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| `global.css`                        | `body.has-navbar::before` backdrop, dark mode variant                            |
| `lib/navigation.ts`                 | `WEB_CUSTOM_HEADER_TOP`, `WEB_BACKDROP_COLORS`, `webHeaderStyle`                 |
| `components/CustomHeaderScreen.tsx` | `useWebBackdrop`, `CustomHeaderScreen`, `HeaderPlaceholder`, `NavigatingOverlay` |
| `lib/use-container-width.ts`        | `useContainerWidth()` — capped width hook                                        |

## Controls and Screen Readers

Use `Pressable` from `components/ui/pressable.tsx`, not the one of react-native. It says that it is a button. On the web react-native-web then draws a real `<button>`, which Space presses as well as Enter. `Button`, `PressableCard` and `SegmentedControl` are built on it.

- `selected` marks an option or a toggle as chosen. The web is told with `aria-pressed` and the phones with `accessibilityState.selected`, as react-native-web ignores `accessibilityState`. Of the other states, `aria-expanded` and `aria-busy` work on both, and `disabled` is enough by itself.
- **A button holds no other control.** A browser would press the outer one at a space typed into a field inside, and VoiceOver does not see what is inside. An area with controls in it is `pressedBy="pointer"`: it takes taps and nothing else. A part of it without controls, mostly its title, is `pressedBy="keys"` and does the same for the keyboard and screen readers. See the cards in `app/(tabs)/lists/index.tsx`.
- **A backdrop is `pressedBy="pointer"` too**, if something else closes what lies on it. If nothing does, it is a button named "Close", beside what lies on it and not around it.
- **An icon by itself needs an `accessibilityLabel`**, and so does a sign such as "+" and every text field, as a placeholder goes away. The same control has the same name everywhere: "Back", "Close", "Bookmark", "Settings". `SwitchRow` names its switch after the text beside it, and `SegmentedControl` asks for a `label` of the whole.
- **An error is `text-destructive`**, not a red of its own. It has 4.5 to 1 on the page, on a panel and on the navigation bar, in light and in dark, but not on the tint of a bookmark. `ErrorScreen` and `DbRecoveryScreen` draw themselves with colours of their own. In dark `text-destructive` is a lighter red than `bg-destructive` and `border-destructive` (see `textColor` in `tailwind.config.js`). `test/contrast.test.tsx` measures these pairs.
- **Green, yellow and blue text is `text-success`, `text-warning` and `text-link`**, never `text-green-500` and the like, which have 1.9 to 3.7 to 1 on the light page. Grey is `text-muted-foreground` without an opacity, and a placeholder `placeholder:text-muted-foreground`. Each has 4.5 to 1 on the page, a panel and a study card, and the grey also on a chosen row. Icons, bars and borders can keep the brighter colours.
- **Right and wrong are not to be told by green and red alone.** A choice in Fill in the Blank and in the course (`ChoiceDrill`) has a tick or a cross in its corner (`AnswerMark`), and a letter that is typed wrong is underlined, `letterClass()` in `components/typing-colors.ts`.
- **Text grows with the setting of the phone**, up to 1.35 times at the largest size that is not an accessibility size. So a button has `min-h-…` and not `h-…`, a row of choices or results can wrap, and a column beside others goes by `fontScale`. Where the text fits, nothing may move.
- **The header of the reader is as high with its settings open as without** (`HeaderRoom` in `app/(tabs)/reader/[bookId].tsx`). Otherwise the book gets another size and is laid out anew as they open and close.
- **What is drawn but not seen is still read out.** A browser reads transparent text, and Tab finds what has no opacity. iOS puts the name of a control together from all texts inside, hidden ones too. So a reading that only keeps its room is `aria-hidden`, on a `View`, or lies in a control with a label.
- **Where a gesture takes the taps** (the study card), a button is `pressedBy="keys"` with `pressBesideGesture()` (`lib/beside-gesture.ts`) in place of `onPress`, which on a phone could answer the same tap of a finger once more. The gesture is a `pointerTap()`: on the web gesture-handler also takes Enter and Space for a tap, and would undo what the button did.
- **A text field where a gesture takes the taps** goes into a `TapArea` (`components/ui/tap-area.tsx`) whose `onTap` calls `focusField()` from the same file, or a tap on it does what the gesture does. A button beside the field, which acts only once anyway, can keep its `onPress` in a `TapArea` of its own.
- **The study card** has a button beside its text, "Show answer" or "Show question". VoiceOver and TalkBack offer the previous and the next card as actions of it, as a phone has no buttons for them. As it turns, the word is told with its reading and its first meaning (`lib/spoken-entry.ts`), since the focus stays on that button. On the web it is taken out of the page as the card turns back or another comes, with what `announce()` gives. The cards beside the one in view are drawn, but only for the eye and the mouse.
- **What comes up away from the focus is announced.** An error is an `AnnouncedText`, or a `LoadFailed`, which is built on it. `useResultsAnnouncement` tells how much a search found, with the reason for nothing in the same announcement, as on the website a second one takes the place of the first, and `announceAnswer` whether an answer was right. A page that lies under another tells its results once it is back on top, if no other page of the same search has told them. What an error is shown in must not come and go while the error stays, or it is told each time: then call `announce()` where the error happens, as `db/provider.tsx` does. The popup of a tapped word tells the word as the page has it, its reading and its first meaning. All of them end in `announce()`: the phones have a call for it, and the web a live region outside of the pages.
- **The reader has a list of the words on the page shown**, `components/PageWords.tsx`, as VoiceOver has a paragraph for one text and taps the middle of it. Its button is in the header only while a screen reader runs (`useIsScreenReaderOn()` in `lib/screen-reader.native.ts`; a browser does not tell), and nothing is worked out before it is pressed. Then the page in the web view gives its text (`page-text.ts` of reader-webview), and `wordsOnPage()` cuts it as the marks of saved words are cut and reads it as the furigana are read, whatever the settings show of either. A word that is chosen is tapped in the page (`tapWord`), so its popup is that of any tap. The list stays behind the popup, out of sight and not read out, and is back on the same word once that closes.
- **Japanese is marked on the web by itself.** `Text` sets `lang="ja"` if all of its text is Japanese, and `Pressable` if its name is. A text that also has Latin letters stays in the language of the page, so give the Japanese in it a `Text` of its own.
- **A link inside a text is a `TextLink`.** A `Text` with `onPress` cannot be reached with Tab.
- **What a swipe offers, `SwipeableRow` also gives to the keyboard and screen readers.** On the web the buttons are always there and show while something in the row has the focus of the keyboard. On the phones each button in the row has them as accessibility actions.

`test/control-names.test.tsx` opens every main page and fails on a control without a role or a name. A new page belongs in its list. `test/real-pages.tsx` draws the real pages with react-native-web in jsdom, and `pressKey` does what a browser does with Enter and Space.

## Several Windows On Web

The browser lets one window at a time open the databases: the SQLite worker holds exclusive OPFS
handles, for the dictionary as well as for `user.db`. `db/web-lock.ts` decides which window that is,
over a `BroadcastChannel`.

- A window claims the databases when it first opens them, when it comes into view, and when the user
  taps "Use Jiten here". The latest claim wins, except that a window out of view never takes them
  from one in view.
- The window that loses them closes them and shows "Jiten is open in another window"
  (`DictDownloadGate`). It does not take them back by itself while the other is in view.
- Its pages go with them, and expo-router writes `/` over the address. So `lib/left-page.ts`
  notes the address as they leave, and the start page goes there instead of to the dictionary.
- It does take them back when it comes into view, or, if it is in view, a second after the other
  window is hidden or closed. A window that crashes says nothing, so there the user taps the button.
- Work under way on `user.db`, such as an open transaction or what a screen saves as it goes away, is
  finished first, for up to 5 seconds. A write that comes after the databases were closed is refused
  with `DatabaseElsewhereError`, and the user is told, once for a run of them. A refused read is not
  reported, as screens read for themselves, so wrap the read that an edit starts with in `startsEdit()`.
- One open of the dictionary at a time: whoever opens it, a start or a download, holds the claim in `db/provider.tsx` (`dictOpenRef`). A hand-over clears it. On web, after 30 seconds that the page was running, an open that has not ended no longer keeps the next return to the window from trying again, or a download from replacing the file and opening that. It closes its copy if it ends after all.
- Open a web database only after `ensureLockAvailable()`, and drop it if `watchHandOver()` says that
  they are leaving.
- Our patch to expo-sqlite makes a failed open leave nothing behind, and lets only an open take the
  handles. Without it, one failed open or one late query locks every window out until a reload.
  `db/sqlite-worker.test.ts` runs the patched worker itself.
- Our patch also runs SQLite's own package (`@sqlite.org/sqlite-wasm`) in place of the SQLite that expo-sqlite brings, which has no full-text search. `web/official-sqlite.js` has the functions that the worker calls, over that package. `user.db` stays in the files of `AccessHandlePoolVFS`, whose layout must not change, or what users have stored is lost.
- Our patch also gives the reason of a statement that failed as it ran, as SQLite words it.
  expo-sqlite threw `Error finalizing statement` in its place, so a full disk or a damaged file was not told from
  any other error.

`db/two-windows.test.ts` runs the real providers in several jsdom windows (`test/browser-windows.tsx`).
Only the worker, OPFS and IndexedDB are modelled there.

### What the browser may delete

Without an account the library of the website is in the browser alone, which may delete what a site has stored if space runs out, or if nobody comes for a while. `lib/website-library.ts` does two things about it, and nothing on phones:

- **It has the browser keep the data** (`navigator.storage.persist()`) once there is a list of the user's own, a studied card, a note on a kanji or a book that was begun, but not within 12 hours of the first visit, as Firefox asks the user. Chrome and Safari decide by themselves. If they refuse, they are asked again after 30 days.
- **It says so if the library is gone.** A note in `localStorage` tells that there was something in it. If `user.db` has to be made anew all the same, `LostLibraryNotice` names the two ways back, signing in and Import Data, until the user closes it or has something here again. It does not come with an account, as the sync brings everything back, nor after a reset on the recovery screen. If the browser deleted the note as well, nothing can be told.

### The journal of `user.db` on web

`user.db` uses `PRAGMA journal_mode = TRUNCATE` with SQLite's default of flushing at every commit. Until JTN-68 the journal was in memory, so a page that died while it wrote left half a write behind and nothing to undo it with.

- **Why.** Of 1,200 writes cut off at a random point, the journal in memory left 1,072 databases damaged after a crash of the page, and 909 after a power cut. 792 of the former no longer opened at all. With `TRUNCATE` it was none of 1,080. Without the full flushing (`synchronous = NORMAL`), 12 of 160 power cuts did damage.
- **What it costs.** Measured in the same way: a review 0.4 ms instead of 0.2, a first sync of 40,000 cards the same 4 s, and a restore of them 10 s, which is less than before (13 s) as it is one transaction now. Starting takes as long as it did.
- **Files.** expo-sqlite keeps a pool of six files, of which `user.db` and its journal take one each. The dictionaries are read into memory and take none. An old build's `dictionary.db` and its journal would make it four. If the pool were full, no write would work at all, so count again before anything else is stored there.
- **The dictionaries** have their journal in memory. They are copies of a download in memory, never written back, so there is nothing to damage. The stored file is read in one transaction (`loadDbBytes()`), as another window can store a newer one meanwhile, and pieces of both would be such a damaged database. If a query of any file says that it is damaged, or on the web its opening, the log has which file, and what this window read and stored lately (`logDamage()` in `db/dictionary-errors.ts`).
- **Storage full.** Our patch to expo-sqlite's `AccessHandlePoolVFS` hands a failed write to SQLite as an error code; the exception that the browser throws would break off SQLite half way. SQLite then undoes the write, the user is told (`db/storage-full.ts`), and the app neither reloads nor offers to reset the database, also if a screen does not catch the error. An update of the app whose migration finds no room is the exception: it ends on the recovery screen, with the reason. The data is intact, and the update goes on once there is room. The journal needs room too, so with none left even a deletion is refused. A sync server without room words its error the same, so `sync()` puts it in words of its own, and only the sync banner tells the user.

`db/web-journal.test.ts` runs the provider on the patched worker itself and cuts its writes off.

### Databases damaged earlier

The journal in memory left databases that are damaged for good. `repairOnce()` (`db/damage.ts`) looks for them as `user.db` is opened on web, before anything is written.

- **What there is.** Of 420 writes cut off at random points, 51 left the database intact, 86 damaged only its indexes, 35 its indexes and unused pages, 211 its tables, and 37 left one that does not open. Most of these open without a message, and answer some queries wrongly.
- **Repaired without a word:** a database that is intact once `REINDEX` has run and has lost no row. It is one transaction on the on-disk journal, kept only if `integrity_check` then passes, so a repair that is cut off or finds no room changes nothing.
- **A damaged table** is never repaired. `quick_check` looks at the pages of the tables first: a row can be left in two of them, and filling such a table again would lose the row and the signs of it.
- **A lost row** shows in the primary key's index, which still names it. `REINDEX` would wipe out that trace, so such a database is not repaired. A row that was being added at the cut can look the same: 10 of the 56 samples with only their indexes damaged go to the recovery screen for that. The other indexes are not asked, as they also hold traces of rows that were only being changed, which are not lost.
- **Rows held twice.** A row that its index had lost was added again by the next sync or edit. The one changed last stays, with a book's text if only the other had it. If no date tells two different ones apart, the user decides.
- **Everything else** goes to the recovery screen, for a backup and a reset. "Dismiss" opens the database as it is, if it opens at all, until the page is loaded again.
- **Once per device.** `PRAGMA application_id = 75` says that a database was found intact or was repaired. A check that fails for another reason, such as no room, lets the app open and is made again at the next start.
- **`writable_schema`** lets SQLite read a file that is shorter than its first page says. It is on only for the recovery screen's backup, never in a database that the app goes on using.
- **What it costs.** For 40,000 cards (57 MB, in Node) the check takes 0.7 s, once, and a repair 1.4 s.

`db/damage.test.ts` damages databases in the old way and runs the provider, the recovery screen and sync on them.

## Response Headers of the Website

`vercel.json` sets them, and `test/website-headers.test.ts` holds them to what the app needs. The local servers do not read that file.

- Every answer: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and a `Permissions-Policy` that leaves the app the microphone and turns off what it does not use. The referrer is the origin alone, also for our own server, since the address of a page can have [the words of a search](#how-its-solved).
- Everything but `/api/*` and `/proxy/*`: a content policy, as `Content-Security-Policy-Report-Only`. The browser writes what the policy would refuse to its console, and refuses nothing. The app reports it too, see [Error reports](#error-reports). The proxy sends a policy of its own (`server/routes/proxy.ts`).

What the content policy allows, and for what:

| Source                                                                                          | Needed by                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `'unsafe-inline'` for styles                                                                    | The app, whose styles are made as it runs, Clerk, and the reader: its page is a `srcDoc`, which goes by the policy of the page around it                                                                                                              |
| Two hashes for scripts                                                                          | The two scripts in the reader's page, which are the same in every page: what passes messages on (`reader-view.web.tsx`), and the reader's own. After a change of either `test/reader-page.test.tsx` fails and says what has to stand in `vercel.json` |
| `'wasm-unsafe-eval'`                                                                            | SQLite. Its worker goes by the policy sent with the worker's own file, so `/_expo/*` has to get the policy too                                                                                                                                        |
| `clerk.jiten.tokyo`, `*.clerk.accounts.dev`                                                     | Clerk, which loads its script from its own host: the first for the live site, the second for a test key                                                                                                                                               |
| `challenges.cloudflare.com`, for scripts and frames                                             | Clerk's captcha on sign-up                                                                                                                                                                                                                            |
| `*.protect.clerk.com`, for scripts, frames and, on any port, requests                           | Clerk's check of a sign-in, which Clerk can turn on                                                                                                                                                                                                   |
| `blob:` for workers, media and requests                                                         | Clerk's timer, word audio, and a file that the user picks to import, which is read with `fetch`                                                                                                                                                       |
| `*.turso.io`, `jiten-dict.m3edge.workers.dev`, `dict.jiten.tokyo`, `*.sentry.io`, `jiten.tokyo` | Sync, the dictionary files (the host of `EXPO_PUBLIC_DICT_MANIFEST_URL`: the second today, [in parts](#the-websites-host), and the first for a way back), error reports, and the API as `EXPO_PUBLIC_API_BASE_URL` names it                           |
| `https:` for images                                                                             | The picture of an imported article, which can be on any site                                                                                                                                                                                          |

A new outside address has to be added there. No `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy` is sent: only the synchronous calls of `expo-sqlite` need them, which the app does not use on the web.

## Refused writes

On iOS and Android `user.db` runs on op-sqlite with libsql. It throws if a statement cannot be prepared, but returns one that fails while running as if it had worked. Foreign keys are on by default there, as on web.

**Nothing may run on a database as it is closed.** Both packages close theirs when the app is loaded again, while another thread may be in the middle of a query, or about to begin one, and then the app crashes. So on a phone it is loaded again only by `reloadApp()` in `lib/restart-app.ts`: it holds back every new query (`db/quiet.ts`), waits up to 3 seconds for those that run, and reloads. If that fails, or has no answer for 3 seconds more, what was held goes on: expo-updates reloads only once an update that is still on its way has arrived. `openDbFile()` and `withTurns()` put every statement behind that gate; one that goes around them is not waited for. A single connection is closed by whoever opened it, after its last statement, and that of an account within `alone()`. Not covered is a reload by expo-updates itself, after an error that ended the JavaScript. Newer packages do more themselves: op-sqlite waits before a close from 15.2.7 on, and expo-sqlite has one lock for a close and for preparing a statement from 58.0.9 on, though none for `execAsync()`.

`wrapUserDb()` (`db/user-db.ts`) sets `PRAGMA count_changes`, with which every accepted write returns one row, the number of rows it changed, even if that is 0. `runAsync()` throws if a write returns none, or if the row counts changes and the driver none, which is a write that failed as it was committed. The error says "constraint" but not which one, since the driver drops the reason, and it goes to Sentry rather than the recovery screen.

- **`OR IGNORE` does not cover foreign keys.** A row whose parent is missing is refused all the same.
- **`writeForSure()`** (`db/sync-local.ts`) is the only way to open a transaction once the database is in use: a sync's writes, a list import, a restore, a change of owner, deleting a list (`lib/delete-list.ts`) and making the [built-in lists](#built-in-lists). It is stored whole or not at all. It runs in `db.alone()` (`db/save-turns.ts`): all statements share one connection, so a save made meanwhile would join the transaction and be undone with it, and a read that finds no room would end it. Whatever else the app reads or saves waits until it is over. `work` must use the database it is given, as the app's own would wait for ever. It sets a mark in `sync_meta` first and looks for it after the commit. Any statement can make SQLite undo the transaction, even a read that needs room, and native says nothing of it; what follows would then be stored on its own. So `work` gets a database that looks for the mark after each read and each refused write, and does nothing more once it is gone. As native does not say why it refused a write either, the first refusal is followed by a large write that shows whether there is room, unless SQLite named damage as the reason (on web).
- **Not noticed on native:** a read that fails part of the way (it returns fewer rows), a failed `BEGIN` (only another open transaction makes it fail, and `writeForSure()` leaves none), a failed `COMMIT` outside `writeForSure()`, a failed schema change, an upsert that updates a row and then fails as it is committed (its count is 0 either way), and a write with `RETURNING`, which gets no count. The app has none of the last.
- **Migrations** are checked, see below.

### Migrations on native

`migrateNative()` (`db/migrate-native.ts`) checks that each step of `USER_DB_MIGRATIONS` took effect. Until JTN-81 a refused step was counted as done once a later one succeeded, and 76 of the 103 could be lost like that without a trace. Web needs none of this: a refused statement throws there, so the launch stops and the next one goes on from the same step. An index is the exception (`isForSpeed()`): it only makes queries faster, and to make one can take more room than there is, or fail on a damaged text. So the app opens without it on both, and each launch tries again.

- **A table, column, index or trigger** counts as added once it is there. Whatever is missing is added at every launch, also if an earlier release skipped it. An index that is not wanted any more is dropped at every launch too, as an older release that is open meanwhile makes it again, and nothing waits for that. A column that comes late gets its values from the cloud at the next sync, if the device syncs. One that cannot be added is reported to Sentry.
- **A step that changes rows** reports a refusal itself. The version then stays at that step, and later ones of its kind wait with it, since the one that makes the built-in lists anew deletes what an earlier one was to keep. The app opens all the same. Until all steps have run (`isUpToDate()`), it makes no built-in lists, refuses a hard sync and warns before a change of account, as words can still lack their date and a list of the user's own be marked as built in. A sync that ran meanwhile passed over those, so each step that changes rows makes the next sync compare everything.
- **Rows that an earlier release left as they were** are repaired once, if that is certain: words and confusion pairs without a date, which never reached the cloud, get theirs, and the next sync compares everything so that they are sent. The rest does no harm, or cannot be told from what is normal. A list in which no word has a place, for one, is also what a hard sync brings back if the list is from before places, and ranking its words would move the place the user has reached.
- **A new step** has to be repeatable, and either add one table, column, index or trigger or only change rows. `partAddedBy()` tells which.

## Error reports

`lib/sentry.ts` sends errors to Sentry if `EXPO_PUBLIC_SENTRY_DSN` is set when the app is built or updated, and never in development. The privacy policy says what is in a report; a change here has to be told there first.

- **It does not use Sentry's SDK.** The SDK adds the address of the page, console lines, requests, the text of what was tapped and the account, and on iOS a native half reports crashes and app starts by itself, past every filter in JavaScript. Build 26 still has the native half, which nothing starts; from build 27 on the package is gone. A test keeps it out.
- **Nothing that an error says is sent.** Drizzle puts the values of a failed query into its message, SQLite the word that was searched for, the browser the text that is no JSON. A report has the first text of `KNOWN_WORDS` that fits, or "(not sent)", a name from `NAMES`, tags from `TAGS`, and the lines of the app's own bundle. A new pattern must be literal.
- **What it has beside:** version, build and update, the system and on phones its version, and the time. No id of the user, the device or the session. `infer_ip: "never"` asks Sentry not to store the internet address; the project has to be set so as well. The project also drops the country and city that Sentry derives from the connection.
- **A device sends ten a day**, the same error once, and none if it cannot keep the count. What cannot be sent, as without a connection, is dropped and counts all the same. Two tabs that fail in the same instant can miss each other's count.
- **Heard of are** what `GlobalErrorHandler` and the error boundary catch, uncaught errors on the website, and rejected promises on phones, which React Native tells nobody in a release. So are crashes of native code on iPhones and iPads, from build 28 on, also those before the first screen, see [Crashes of native code](#crashes-of-native-code). On Android they are not.
- **What the content policy refuses** on the website is reported as `PolicyError`, with the tag `content_policy` and five a day at most (`lib/policy-violations.ts`). It has the directive, the service or the host, and the place if that is in the app's bundle or a service's script. A host that is none of the services is named only for scripts, workers and frames outside the reader, since the site of a book or of an article's picture tells what the user opened. The reader's page passes its own events on to the app's, and their text ends with "in the reader". What comes from the address of an extension is left out. An inline script outside the reader, where the app has none, is `script-src refused inline` without a place, one report a day for all of them, as an extension may have put it there. `script-src-elem refused inline in the reader` can also be an extension's, but from many devices it means that the hashes in `vercel.json` are not those of the reader's scripts.
- **Reading a report:** frames have line and column of the bundle. On phones function names are there too; on the website they are minified, so the source map of that build is needed.

### Crashes of native code

iOS hands an app its own crash at a later start, through MetricKit. `modules/crash-reports` is a native module of our own that takes it before React Native begins, and keeps the last five in `Application Support/crash-reports`. `readCrashes()` (`lib/native-crashes.ts`) reads them as JavaScript starts and once more after 20 seconds, as iOS can be late. They go through `lib/sentry.ts` and its limit for the day, with the tag `native_crash`. One stays until it is sent: without a connection, above the limit, or if the server is busy, it is tried again on another day, and counts for that day too. The native side reads as little as it can, as no update can mend it.

- **What is in it:** the signal and the kind of exception, the numbers of its code and of the reason for which iOS ended the app, such as `0x8badf00d`, build, update and version of iOS, and the stack of the thread that crashed: for each frame a binary, its build id and the place in it, a hundred at most from the one that crashed. Never the text of an exception or of a reason, as that can have what somebody wrote; the native side does not read the one and takes only a number from the other.
- **The update** is the one that JavaScript last ran with, if that was the same build. A crash before any JavaScript in a newly installed update has that of the start before.
- **If the app crashes at every start,** nothing is sent, as JavaScript sends it. TestFlight then is the only source.
- **Apple's older interface** (`MXMetricManager`), as the one that came with iOS 27 [crashed by itself](https://developer.apple.com/forums/thread/865420). An update can switch the module off: `IS_WANTED` in `lib/native-crashes.ts` holds from the next start on.
- **Reading one:** a frame has an address. What is above `image_addr` of its binary is the place in that. Expo keeps the symbols of a build among its artifacts (`buildArtifactPaths` in `eas.json`), but not for ever, so download them after each build. Then `atos -o jiten.app.dSYM/Contents/Resources/DWARF/jiten -arch arm64 -offset <place>` names the function.
- **To try it** takes a real iPhone without a debugger: the simulator never tells of a crash. What comes after can be tried there, with a file `crash-1.json` in that folder.
- **A branch for an older build** has to leave `modules/` out. The app goes on without it.

## Privacy policy, other public pages and credits

`public/privacy.html`, `public/support.html` and `public/delete-account.html` are plain pages at https://jiten.tokyo/privacy, `/support` and `/delete-account`. The build copies `public/` to the website, and a rewrite in `vercel.json` stands before the one that answers with the app, so they open without the app, an account or the dictionary. Settings and the sign-in and sign-up pages link to the first two (`components/PageLinks.tsx`), and those to the third, which is for somebody who no longer has the app: a store can ask for such an address. The app claims no address of the website, so a link to one of them opens in the browser.

**The policy has to stay true.** Change it, with its date, in the same change as what the app stores, sends or asks permission for, or a new service that receives data. What deleting an account removes stands in `delete-account.html` too.

The iPhone app declares the same to Apple in its privacy manifest: `LINKED_DATA` and `UNLINKED_DATA` in `app.config.js`. That comes with the native build, and App Store Connect asks the same questions. So before an update over the air collects more, a build has to go out that declares it. The name from Google is declared from build 28 on, and error reports from build 27 on, so an update for an older build must not have a DSN. `pod install` adds the reasons for the system functions that the packages use.

`lib/credits.ts` is what Settings shows of the sources of the data. `test/public-pages.test.tsx` fails when `THIRD_PARTY_NOTICES.md` lacks one of them or has another licence for it.

## Cloud Sync

The app syncs user data (lists, flashcards, books, corrected readings, summaries of practice sessions, mixed-up words, course progress, kanji notes) across devices using Clerk for authentication and Turso (hosted SQLite) for remote storage. The system is offline-first — everything works locally, and sync happens in the background when connectivity is available.

### Architecture overview

```
User signs up (Clerk)
  → Once there is something to send, the app asks the server for access: a token, and which database it is for
  → Server creates the user's own database, if there is none yet (server/lib/user-database.ts)
  → Client connects to that database via libsql
  → Sync engine pushes/pulls changes bidirectionally
```

The local SQLite database is the source of truth. The remote Turso database is a mirror used for cross-device sync. If sync is disabled or offline, the app functions identically — just without cloud backup.

### Authentication (`lib/auth.tsx`)

Uses Clerk (`@clerk/clerk-expo`) for email + password auth. The sign-up always asks for a code sent by email, and a sign-in does if Clerk wants one, as on a new device. If `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` is not set, the app runs in local-only mode with `userId: "local"` — no sign-in screens, no sync.

Auth screens live at `app/sign-in.tsx` and `app/sign-up.tsx`. The root layout (`app/_layout.tsx`) gates tab access behind auth state. It sends signed-in users back to the page they came from, or to the dictionary if they opened the sign-in by its address, from beside the pages (`components/LeaveAuthScreen.tsx`), so only once the dictionary is open: a redirect before there are pages has expo-router mount the whole app anew, and every database is loaded twice. So the auth pages are rendered first. On the way back only they are closed, as a start at `/` leaves a second set of tabs at the bottom of the stack, which nobody has seen. Without a Clerk key their hooks would throw, and `withClerk()` from `@/lib/auth` leaves the pages empty then.

Both lie in an `AuthPage` (`components/auth/AuthPage.tsx`), which keeps the form in the middle above the keyboard, and scrolls where a small phone or large text leaves too little room. Every step after the first starts in its field. `useAuthRequest()` runs the requests: it shows their errors, and gives a button the focus back that a browser takes from it while it is disabled.

**What a start waits for** (`AppShell` in `app/_layout.tsx`): the fonts and the stored flags, which are on the device, before anything is drawn. Then the dictionary, whose first screen offers the download, and beside it Clerk, for 5 seconds at most once the dictionary is open: if they began earlier, somebody who is signed in could see the pages without the account for a moment. The dictionary is no account's. The user's database, the sync, the questions about the account and every page come only once both are there, since they need to know whose they are. Until then it says "Opening Jiten...".

**A start that does not end**, on the website. SQLite and its worker are two files that come only with the first open of a database, and SQLite again once another window has had the databases.

- **One is missing, cut short, or another page in its place,** as after a deploy, when an open page still asks for the files of the day before. Our patch to expo-sqlite says so ("SQLite could not be loaded", `not-loaded` in `classifyOpenError()`), also for a worker that never started, which by itself tells nobody. The start screen says that a part of Jiten could not be loaded, and "Retry" reloads the page (`mustReload`), as only a new page knows the files of today. Without a connection it tries again in the page. A browser that has no memory left for SQLite is told apart.
- **One never answers.** After 30 seconds `DictDownloadGate` says beside "Opening Jiten..." and the like that it takes unusually long, with "Reload". It ends nothing: a start that is only slow goes on, and the notice goes with it. It does not come while a download is being stored, which a reload would lose. With a stored dictionary of 120 MB the start took one second, 15 with the two files over a slow 3G network (50 KB a second, 2 seconds for each answer), 18 at 31 KB a second and 28 at 20. With page and worker slowed six times it took 4, and a first visit 2 from the end of the download.
- **The stored dictionary does not open.** "Retry" opens it again, as a reload would. Only if that fails as well does the next one offer the download. A phone has tried twice by itself, so there the first one does.

#### Apple and Google

Both pages have a button for each provider in `offeredProviders()` (`lib/provider-sign-in.ts`), above the form. A first sign-in makes the account, so it has the same `user.created` webhook, the same wait for the new database and the same question about local data as a sign-up: all of them go by the user id.

| Variable                     | `1` shows the button for |
| ---------------------------- | ------------------------ |
| `EXPO_PUBLIC_APPLE_SIGN_IN`  | Apple                    |
| `EXPO_PUBLIC_GOOGLE_SIGN_IN` | Google                   |

They are read when the JavaScript is bundled: from `.env.production` for the app, and from the Vercel project for the website. Metro keeps files it has bundled with the old value, so the first update after a change is `yarn update --clear-cache`. No client ID is in the app, as Clerk holds them.

- **On an iPhone**, Apple's sheet gives a token, which Clerk takes. Google has the browser sheet of the system, which comes back to `jiten://sso-callback`: Clerk has no native Google sign-in before `@clerk/expo` 3. Clerk refuses that address unless it is on its list for mobile redirects.
- **On the website** the page is left for the provider's, and `app/sso-callback.tsx` goes on from there.
- **On Android** there is no button.
- **A build without Apple's sheet** gets this code over the air too. It has no `ExpoAppleAuthentication`, so it has no button, and nothing loads that package. Google's is not shown on an iPhone without Apple's: App Store Guideline 4.8 wants an equivalent beside it. `test/build-without-apple.test.ts` and `test/provider-sign-in.test.tsx` keep it so. Such a package may only be loaded where it is used, with `import()`.
- **Not Clerk's own hooks** (`useSignInWithApple()`, `useSSO()`): they give the same answer when the user cancels and when there is no connection, and ask Apple for a name that nobody needs.
- **The same address as an existing account:** Clerk signs in to that account if both have confirmed the address. With an address that Apple hides it is another account.
- **An account without a password** is deleted like any other. The rule about the last sign-in goes by the session's age, whatever it was opened with.

#### A forgotten password

"Forgot password?" on the sign-in page (`components/auth/ResetPassword.tsx`) has Clerk send a code by email, checks it, sets a new password and signs in; if Clerk wants a second code after that, the page goes on as after a password. An address without an account, or whose account has no password, is not told apart by the page: it says that a code was sent if there is such an account, and takes every code for a wrong one.

On a phone, or in a browser that is offline, a request of Clerk's sign-in or sign-up that does not get through ends without an error and changes nothing. So both pages look whether there was an answer (`answered()` in `lib/clerk-errors.ts`), which also has the sentences for Clerk's error codes. `test/clerk-server.ts` runs the real clerk-js over a server that is made up, to test such things.

On the website Clerk checks that whoever signs up is no bot. The sign-up page and `/sso-callback`, where a first sign-in with Apple or Google makes the account, have an empty element with the id `clerk-captcha` for that, where the check shows itself if someone has to do something for it. Without it Clerk can only turn such a person away.

**Always use `useAuth()` and `useUser()` from `@/lib/auth`** — never import directly from `@clerk/clerk-expo`. The wrappers handle local mode (no Clerk key) by returning safe defaults (`userId: "local"`, `user: null`) and avoid crashes when Clerk hooks are called outside `<ClerkProvider>` or when the user is not signed in.

`signOut()` also forgets how this device reaches the account's cloud data (`forgetTursoToken()`), and so does deleting the account. The first sync after signing in again sets it up anew. "Sign Out" in Settings goes through `endSession()` (`lib/end-session.ts`), which first asks the sign-in service for a token: without a connection Clerk ends the session on a phone in the app only, and the next start would bring it back. If the server has no such session any more, `signOut()` ends it here.

**An account belongs to one instance of Clerk**, and so do its session and its cloud. `clerkInstance()` (`lib/clerk-instance.ts`) reads the instance's host from the publishable key. Clerk stores its session on a phone under a fixed name, so `lib/auth.tsx` adds the host to it, and no instance is ever sent another's session. For the data on the device see [Account change detection](#account-change-detection).

### Flags (`lib/flags.ts`, `stores/flags.ts`)

A part of the app can be off until it is turned on for one account or for everybody:

- **For an account** in the public metadata of its Clerk user, in Clerk's dashboard: `{ "flags": { "syosetu": true } }`. The app can read that but not write it. Only `true` counts.
- **For everybody**, signed in or not, in `EVERYONE` in `lib/flags.ts`, with an OTA update and a deploy of the website.

Ask `useFeature("…")` in a component and `isFeatureOn("…")` elsewhere, and nothing else. `useAccountFlags()` in the root layout keeps them: nothing is drawn before they are known, another account brings its own, a sign-out drops them, and the account is asked again whenever the app comes back into view. Clerk keeps no user on the device, so `account-flags` in AsyncStorage holds the last answer, for a start without a connection. It counts until Clerk's server has said who is signed in, which `useIsAccountConfirmed()` tells: `isLoaded` also becomes true when Clerk has given up on reaching it. So the flags stay after a session was ended elsewhere until the server names the device's client: when the app starts, the website comes back into view, or somebody begins to sign in. A start without a connection does not do that, nor one for which the server has no client.

A page that needs a flag has to be guarded as well as the button to it, since a link can lead there: name it in `guardPages()` (`components/FeatureGuard.tsx`) in the layout of its stack, which opens another page in its place. The page `/_sitemap`, on which expo-router would list them all, is turned off in `app.config.js`.

#### Without the course (`rtk`)

`useDatabase().course` (`db/course.ts`) has all that the course says of a kanji: number, keyword, lesson and primitives, from [a file of its own](#the-course-file). It is null without the flag, and nothing else gives these, so a page that reads them from there shows none. Besides that:

- The Learn tab is gone, as the course is all it holds, and its pages open the dictionary. A primitive's page opens the start of its tab, and a page of a course list the Lists page.
- The lessons are left out of the lists and not made. What was stored of them stays, and syncs.
- A meaning stands where a keyword did, also on flashcards. The settings of a list keep the keyword and the cloze unless something else is chosen.
- The learner's own story stays, to read and to edit. `{self}` in it is their own keyword or the meaning, and a link to a primitive is plain text. The field for the keyword is gone.
- The figures of all lists leave the course's answers out (`answersOf()` in `lib/list-scope.ts`), but not the streak. A mix-up counts by its events, which do not sync, so those from another device count as they are.
- Kanji the learner marked for review in a lesson stay marked, and show with the others. Answers to them are stored under the temporary list then (`describeFlags()`), so that they count for all lists.
- The cards of the lessons sync to a device that has no lesson lists. A restore gives the cards of a file their list (`withListsOfCards()`), as they would be refused without.
- The server adds no crowd story to a prompt (`server/lib/account-flags.ts`).

### Each user's database (`server/lib/user-database.ts`)

The server alone names the database: `user-` and the first 128 bits of the SHA-256 of the Clerk user id, in hex. The host allows lowercase letters, digits and dashes. `<name>-<organization>` is one part of the address, which may have 63 characters, so the organization's name may have 25.

- **Access** (`/api/turso-token`). The answer is `{ jwt, url }`: a token for a day, and the database it is for. As a rule that is two requests to the host, at the same time: for the token, and for how much the database was used.
- **A database that is missing** is made there and then, which is how every one begins. A sign-up alone makes none, nor does an app that has nothing to send: it asks with `?existing=1`, and the answer is 404 with the code `no_database`. Builds before that ask without it, and get theirs at once. Before that the server asks Clerk whether there is such a user, since a session token stays good for a moment after its account is gone. If not, the answer is 401 and nothing is made. It asks again once the database is there, and deletes it if the account went meanwhile. Of two requests at once one makes it, and both get a token.
- **`user.deleted`** (Clerk's webhook, `/api/provision-db`) deletes it at the host. One that is not there counts as deleted, as of an account that never synced. What else Clerk says, `user.created` too, is answered and ignored. The app has emptied the database before, unless the cloud was not available, see [Account change detection](#account-change-detection). This does away with what was left, and with what another device sent since. If any of this fails, Sentry is told why, once a day and process. A delivery whose signature cannot be checked, as with a wrong or missing `CLERK_WEBHOOK_SECRET`, is only in the log and in Clerk's dashboard.
- **No room at the host.** Its plan has a limit of databases, and of rows read and written in a month. If it refuses a database or a token, or does not answer, the answer is 503 with the code `sync_unavailable`, and [the app asks less and less](#a-cloud-without-room). Once a database was made the server counts them all. From 70 on it tells Sentry, and again at each ten more, and it does when a database is refused, each once a day and process (`server/lib/warn-lead.ts`). Whether that becomes an email is set in Sentry's alert rules. That needs `EXPO_PUBLIC_SENTRY_DSN` on the server too; without it only the log has it. That the month is used up is reported by the app, as an error that begins with `BLOCKED:`.
- **The plan as a whole** (`server/lib/plan-usage.ts`). Once an hour, beside a token, the server looks at what all databases together have used of the host's plan. At 50, 75 and 90% it tells Sentry, each once a day, and at the next look if Sentry did not take it. The limits stand in the code, and have to change with the plan.
- **Rows read.** Beside each token the server asks the host how many rows were read of that database this month. Above `TURSO_ROWS_READ_A_MONTH` it gives none until the next month, and answers 503 with `sync_unavailable`; the app then does as [without room](#a-cloud-without-room). Without the setting that is 50 million. To compare all of two years of data with the cloud reads about 45,000, and 70,000 in builds up to OTA 52, so that is at least 700 times. The account can be deleted all the same, see [Account change detection](#account-change-detection). Sentry is told once a day and process, without the name of the account. If the host does not say within 1.5 seconds how many it was, the token is given, and Sentry is told of that too.
- **Webhooks come late, twice and in any order.** The signature is checked with `CLERK_WEBHOOK_SECRET`. If Clerk or the host fails, the answer is 503, and Clerk sends it again: 8 times in about 28 hours. A database that existed before is only deleted for a signed `user.deleted`, never because Clerk does not know a user.
- **Size.** The same answer says how many bytes the database holds. Above 200 MB (`MAX_STORED`) the server gives no token, and answers as above the limit of rows read. Five years of daily study are about 35 MB, and 50,000 cards, their words, 300 books and 50 imported novels 114 MB. Rows deleted in the app stay in the cloud as marks, and a database does not shrink by itself, so an account that is above it needs our help, or a higher limit. Sentry is told of the first account above half of the limit, and of one above it, each once a day and process and without its name, which is in the server's log. What is on the device stays there, and the account can be deleted. A server that says itself that it is full still gives what it has: the app goes on pulling, unless it has a new table to make there first, and says that there is no space (`serverRefusalMessage()`).
- **What remains.** An empty database, if the account is deleted while its database is made and the look-up or the delete after that fails or never happens. One with whatever it holds, if every try to delete it fails: Clerk's dashboard can send a `user.deleted` again for 7 days. On paid plans the host can restore a deleted database for up to five days.

`server/user-database.test.ts` plays the host and Clerk.

**Server-side env vars** (set in Vercel dashboard):

| Variable                  | Purpose                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TURSO_API_TOKEN`         | Turso platform API token (from `turso auth api-tokens mint`)                                                                                                                                                                                                                                                                                                         |
| `TURSO_ORG`               | Turso organization slug                                                                                                                                                                                                                                                                                                                                              |
| `TURSO_GROUP`             | Database group name (cluster)                                                                                                                                                                                                                                                                                                                                        |
| `TURSO_ROWS_READ_A_MONTH` | Optional. Rows that may be read of one user's database in a calendar month, 50,000,000 without it                                                                                                                                                                                                                                                                    |
| `CLERK_SECRET_KEY`        | Clerk secret key, to verify session tokens and look up users                                                                                                                                                                                                                                                                                                         |
| `CLERK_JWT_KEY`           | Clerk's public key in PEM form, to verify session tokens without a request to Clerk. Without it, or if a token is not signed with it, Clerk is asked for its keys. Change or remove it when Clerk changes its key, as tokens of the old one are good until then. It can go in as a single line, with its line breaks left out, so that none of it is lost on the way |
| `CLERK_WEBHOOK_SECRET`    | Webhook signing secret from Clerk dashboard                                                                                                                                                                                                                                                                                                                          |

### Turso client (`db/turso-client.ts`)

`createTursoClient({ jwt, url }, renew)` builds a `@libsql/client/web` client for the database that the server named. The app works out no name of its own. `getCloudAccess()` (`lib/turso-token.ts`) keeps the server's answer on the device for each account, the token and the database together, and takes anything else stored there for nothing. Clerk gives the session token of whoever is signed in at that moment, so its `sub` has to be the account that the access is for, before the request and once more before the answer is stored. `getToken()` of `useAuth()` gives no token of another account either, and `accountDeletion()` does not go on with one. The token lasts a day. If the server answers 401, because the token has expired, was revoked or is another account's, or any other 4xx once the date in the token has passed by the device's clock, the client asks for a new one, for up to 10 seconds, and sends the same request again. So a sync, a hard sync or the deletion of an account goes on where it was, and a device that was offline for months syncs at once. If there is none, the sync fails with the reason, and the client asks again after a minute at the earliest. Without a connection to ask, it fails as any sync without one does, and the next one asks again. A new token that is refused too is replaced once more, as the one on the device can also be an old one, and then not for a minute. A token that the device has no room to store is used all the same. Each request has two minutes, see [Requests that are not answered](#requests-that-are-not-answered). `isSyncEnabled()` returns false if env vars are missing or in dev mode without `EXPO_PUBLIC_DEV_SYNC=1`.

`test/account-switch.test.tsx` has the token expire at each stage of a sync, on both platforms.

**Client-side env vars**:

Runtime app code should read these through `lib/env.ts`. That file is the typed facade for runtime defaults and validation; `lib/envRuntime.ts` is the only app file that should read `process.env.EXPO_PUBLIC_*` directly.

| Variable                            | Purpose                                                     |
| ----------------------------------- | ----------------------------------------------------------- |
| `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk public key (presence enables cloud mode)              |
| `EXPO_PUBLIC_API_BASE_URL`          | The server (e.g. `https://jiten.tokyo`). No sync without it |
| `EXPO_PUBLIC_DEV_SYNC`              | Set to `1` to enable sync in dev mode (disabled by default) |

`yarn check:env` enforces the env contract in `lib/envContract.js`, the declarations in `environment.d.ts`, and blocks direct public env reads outside `lib/envRuntime.ts`. Release scripts run this check before EAS build/update.

### Sync engine (`db/sync-engine.ts`)

The `sync()` function runs a full bidirectional sync cycle:

1. **Ready the server** (`db/sync-schema.ts`) — brings the remote tables up to date and works out which columns both sides have. See [Setting up the server](#setting-up-the-server)
2. **Compare** (`db/sync-compare.ts`), if the server has changed — finds every row that is newer on one side, or missing there. See [Comparing](#comparing)
3. **Pull (server → device)** — takes the rows that are newer on the server by key, 1000 at a time. They are stored 200 to a transaction, as what the app saves meanwhile has to wait for it. The server refuses to send too much at once (10 MB by default in libsql-server, about 13,000 cards); a page that is still too large is halved
4. **Push (device → server)** — sends what the compare found and what changed since the last push, 500 rows at a time. Each request names the statement of a table once (`patches/@libsql+client`), as it is longer than most rows. The server only replaces an older version. A row it did not take is fetched instead
5. **Blob column sync** — syncs large content columns (e.g. `books.raw_content`) separately. Pulls when local is missing it; pushes once when remote is missing it. Pulls also if the push failed because the server is full. Runs after the regular push so metadata rows exist on remote before content is attached. It asks the server which texts it has by their ids, and reads one here only to send it. The progress shown leaves room for the texts, as each is a request of its own. A text the app stored while the server's was on its way stays

Every step checks, or follows a check, that this device's data is recorded as belonging to the signed-in account (`requireOwner()` in `db/data-owner.ts`). A compare would otherwise upload everything another account left here.

**The text of a deleted book.** It is kept for 30 days from the deletion, by the cloud's clock, since a device that has not heard of the deletion can bring the book back by reading on, perhaps without having the text itself. After that it is emptied in the cloud and then here (`dropOldTexts()`), and the row stays as the record of the deletion. The date of the deletion is that of the device, so one whose clock is more than 30 days behind has the text emptied with the next sync. Where this device does not tell the cloud of the deletion (`IS_DELETION_SENT`), since no account has had the books here or the book was only previewed, `deleteBook()` and Delete Data empty it here at once. If the cloud knows the book all the same, as after a restored backup, its copy of the text stays.

`db/sync-devices.test.ts` runs the engine with several devices and one server and checks what they all end up holding. The server in tests is `test/sync-server.ts`.

#### Comparing

A date says when a row was edited, not when it reached the server, so no record of the last sync can tell what this device has missed. A compare looks at the rows themselves. Each side adds up its rows by day (a count, and a checksum over keys and times of day), and only days that differ are listed row by row. Two sets of rows that add up to the same are taken for equal and stay apart, so the checksum must not add up keys or times as they are: rows restored or imported together share a date, and the keys of notes are single characters. Of a key it takes the last five characters, so an id that is made from another one has to end in another way. A day with more than 500 rows on both sides, as an import leaves, is first split by the last two characters of the key. What is left of a day may be any number of rows, as on a new device after an import, so they are listed 20,000 at a time by key.

- **When.** The server raises `push_version` with every batch of a push that changed something. A device compares when that is not the version it last knew: at once when the app is opened or the user asks, and otherwise at most every ten minutes (`COMPARE_INTERVAL_MS`). It also does the first time after an update, after a repair or a restored backup, and when the clock was set back. After its own push it knows the new version without comparing, if nobody else pushed in between. So a single device never compares again after the first time. Were a compare found to miss something, a new name for its mark (`COMPARED_VERSION_KEY`) has every device do one more.
- **Only what was changed** (`db/changed-rows.ts`). Each batch of an upload that raises `push_version` also leaves a note in the cloud's `sync_meta`, in the same transaction: `changed_rows:<version>` has the ids of its rows. So a compare asks for the rows of the notes since the version it knows, and for those that were refused here before, and not for the whole library. A version has one note, whoever uploads at the same moment.
- **Of everything, it still is** if a note is missing, as after an older build or the move of cards to new list ids, or if the notes are longer than 1 MB; where the list above says "the first time", "after a repair" and so on; and before a hard sync. A note has a random tag, and the device remembers that of the version it knows (`compared_at_tag`): an older copy of the cloud that has counted on past that version has another one. The notes of the last 200 uploads stay, so a device that was away longer compares everything.
- **Once a week it is of everything too** (`compared_whole_at`), with the first news after the week has turned, which is at another time for each device (`isWholeDue()`). It is there for what a fault of ours, or a change to a row without a new date, leaves different without anyone knowing: that stays for a week at most, if other devices upload meanwhile. It only counts once the sync got through.
- **Cost.** A compare of everything reads every row on the server once. SQLite sorts rows to group them, and each of them is then counted twice, so the days of the two large tables are added up one after the other, through the index by date (`sumsByDay()`). In tables without that index this would read far more. If that search does not get to the last day, as with a damaged date that has a NUL in it, the rows are grouped after all. With two years of study that is about 45,000 rows, and about 850 for 150 cards that were studied on another device. `test/rows-read.test.ts` counts them, and fails if they become more. If the cloud has words of a built-in list newer under its old id, each compare also asks which of them are in a list of the user's own: 220 KB for 11,000 words. Between compares, a push takes the rows edited since `last_pushed_at`, which costs no reads. It looks back five minutes further, because rows written together can carry the time at which the writing began.
- **When the sync then fails.** While the server is full or refuses writes, the app tries again every 30 seconds, and nothing would record that it had compared. So what a compare found is kept in memory until a sync gets through (`foundBefore()`, with `LastFound` in `db/last-found.ts`), less the rows that have arrived since. For ten minutes the tries in the background go on with it instead of comparing, and send what was edited since by its date. The app compares anew when it is opened, when the user asks, and after a restored backup or a hard sync, which clear `compared_at`. A device too full to store `compared_at` goes by `last_change_stored` instead, which both change as well (`markOf()`). Code that changes a row without a date of now is only noticed by the next compare. A compare that itself fails is tried again.
- **A clock that was set back.** While it is behind `last_pushed_at`, or behind `compared_at`, what is edited looks as if it had been sent, or found by the compare. Each `markDirty()`, each answer in a study session, and each try of a sync before it asks for a connection, looks for that (`noteClockSetBack()`), and clears `compared_at_version` and a `compared_at` in the future, and drops what an earlier compare left in memory. So the next sync to get through compares, even once the clock has caught up, and until then an account switch warns (`hasUnsentChanges()`). After one sync that got through, `last_pushed_at` is right again. A hard sync does not go by any of this: it [always compares first](#hard-sync-componentshardsyncmodaltsx). **Not covered:** an edit that is not noted, and one made while a sync runs that then gets through, if by its date it is more than five minutes older than the start of the upload: the end of that sync takes the note away. The latter also has no warning if the clock went back during that sync. An edit is not noted if the app was closed between the two writes, or if the device had no room for the note. Such an edit stays on the device until the next compare, which news from another device or a hard sync brings. An account switch before that does not know of it, and then it is lost for good. The same goes for a practice session that ended, by the slow clock, more than five minutes before the last sync to get through: sessions are only sent by date, so no compare finds it, and only a hard sync still sends it.
- **What takes part.** What the push filters let through, on both sides. An unsaved book on the server takes part as well, unless this device had it and dropped it to make room. If a book removed elsewhere is dropped here after a download that was cut off, a try that goes on with the earlier compare can bring it back under Recent, at the place the other device had. Nothing is lost, so this is left as it is. The starter book does not until it is changed, nor does a card dated 1970 (`UNTOUCHED_DATE`) that has no progress, nor an entry whose list is gone.
- **Rows removed outright**, not marked deleted, look as if they had been missed. Any new code that deletes rows of a synced table has to be covered in `db/sync-compare.test.ts`.
- **Practice sessions** have no deleted state. They are pulled by compare but only pushed by date, and by their ids if they were made later (`sessions_made_here`), or a history cleared on a build before `sessions_cleared_until` would return from another device. Only a hard sync, which deletes them next, and a device that has not sent anything yet go by the compare, and send those that the cloud lacks. What came from the cloud is not sent back, but for what a device that was away had fetched before its upload broke off. See [Cleared practice history](#cleared-practice-history).
- **Older builds** use dates. They can still replace a newer row; a device that has it finds the difference and sends it again. One that syncs between two batches of a push misses the rest until it is updated, as it misses any row that arrives later than its date.

#### An answer that was lost

A phone that is put away in the middle of a sync can have sent its changes without hearing that they arrived. For most rows that does not matter: they are sent again with the same date, and the cloud leaves them. A new letter size and a built-in list go by it, though. Sent again, a size would be put on top of one that another device chose since. And a list that does not know that the cloud had its settings would take them for changed here, and put them over later ones.

So a push with such rows has the cloud note which of them it takes (`leaveReceipt()` in `db/receipts.ts`), in the same batch, under `<mark>:taken` beside [the device's mark](#a-cloud-that-was-lost). The next sync gets that along with the version, without a request of its own, and goes by it as by the answer (`noteSent()`).

- **Why the cloud has to say it.** If it has something newer than what was sent, that can be from a device that had seen it, or the push never arrived and the other device knows nothing of it. In the second case the size has to be sent again. The rows look the same in both.
- **Noted before the rows are written**, as two devices can give a version the same date. Only what is newer than what the cloud has is taken.
- **What was noted stays**, as it stays true, when another upload comes: the next batch, one from a second tab or from a phone with the same mark, or an earlier one that arrives late. Each sync downloads the notes, so the cloud keeps the last 30. What is not among them is sent again, as without them.
- **If the book was dated here since**, its date says nothing about the size. Each try for a new size dates the book 1 ms later, and a download that comes meanwhile dates it too, but leaves the size alone. So the book here can have the very date of a row in the cloud with a size that another device chose, or get it later, and a compare, which goes by the date, would not find it. Such a book is noted with the version that arrived (`SIZE_UNSURE_KEY`), and each sync asks the cloud for its size, until the cloud has a version that is no older than the one here. That size is then taken. An answer that is older than what arrived is from a copy of the cloud that lags behind, or from an older copy that took its place, and does not count. A page that was read stays.
- **Two phones with the same mark**, as one was set up from the backup of the other, read each other's notes. So that of a list has a number made from what it says (`readContents()`), and counts only if the version with that date says the same here. That of a size has the time at which it was chosen.
- **No other device is woken.** The note comes before the changes are counted, so it raises no version.
- **Not covered:** a push that arrives only after the next sync has asked. That sync goes on as if it had never arrived, and can put its size over one that another device chose meanwhile. If it is cut off before that, the one after it knows better.
- **Not covered, while a device is unsure of a size** (found in tests, never seen in use):
  - **A backup from another device** is restored on it before its next sync. Then the size in the backup gives way to the one in the cloud, if the cloud's is no older than what arrived.
  - **Two windows at once.** While one window waits for the cloud's answer, the size is changed and changed back, here or on another device, and the other window sends or downloads that. The window that waited can then take the older answer: if the other one has not got as far as the sizes yet, or, also where the device is not unsure, if the book here was dated later than in the cloud, as by reading on. Then the older size wins everywhere, or the sizes differ until the book is dated again.
  - **An older copy of the cloud takes its place** and the next sync is cut off. Then the size here stays, and gets to the others once one of them sends something or the book is read on. Until then each sync asks for it.

#### A cloud that was lost

The host can lose the database of an account, or somebody deletes it by hand. Then an empty one takes its place under the same name, or an older copy does. The devices still have everything, so each of them sends all of its data again (`db/lost-cloud.ts`, `db/lost-cloud.test.ts`).

- **How a device knows.** It leaves a mark of its own in the server's `sync_meta`, `pushes_of:<random id>`, which counts the batches of it that changed something. No other device writes that mark, unless it has a copy of this one's database, as a phone that was set up from the backup of another: then both count in it, and the count of one can hide what the other has lost. It comes with the answer that has `push_version`, so it costs no request. If it is missing, or has counted less than the device knows, something that it sent was lost. So was something if `push_version` is lower than at its last compare, if `sessions_cleared_until` is earlier than the clearing that the device last carried out, which raises neither of the two, or if a table or a column is missing. Nor can an older copy hide that has counted on to where it was: with the same answer comes the tag of one [note of changed rows](#comparing), that of this device's last upload or of the version it knows, whichever is later, and there another upload has another tag. A note is gone after 200 uploads, and then its absence says nothing. Then `beginAnew()` takes nothing as sent, sets up the tables, and the same sync goes on with a compare. Error reports tell of it.
- **No false alarm.** No clock is asked. A push whose answer never came only makes the cloud's count higher than the one known, which the next sync takes over: it may also take from the cloud's [receipts](#an-answer-that-was-lost) what has arrived. Two tabs of a browser share the note of the mark, which has its count in it, so they never mix up two marks. The host may answer a read from a copy that lags behind, so before a device believes in a loss it asks again in a write transaction. By the [host's documentation](https://docs.turso.tech/sdk/ts/reference) those go to the primary also from a replica; that was not tried against the hosted service. Should it be wrong all the same, it sends everything once, and every device compares once. Of what the cloud has, that changes at most the place in a built-in list, as above. The version is raised only if the mark or the version says that something was lost, and not for a missing column alone.
- **Why not one id for the database.** An older copy has the same id. And its version can be as high as before by the time a device comes back, if others have sent something since. That was tried: in random runs, practice sessions and edits stayed lost.
- **The first time** a device has no mark there, which is so after the update that brought this, it leaves one and compares once, as the cloud may have been lost before. That does not raise the version, so it wakes no other device.
- **Nothing is deleted for it.** A compare takes a missing row for one to send. What was marked as deleted goes back as deleted. A cleared practice history stays cleared, since the device takes the date of that to the new database. In a [built-in list](#built-in-lists) the words of both count, so a list that was started over since an older copy, or since a device last synced, is back at the place it had. If the sync breaks off, the next one begins anew again: what tells of the loss is forgotten last.
- **Older builds** know no marks. So that they compare too, `beginAnew()` raises the version by 1000, which none of them can have known. They cannot set up a database without tables, nor send a practice session again: for that an updated device has to come first, or the session to be on one. If an older copy has the very version that such a build knew, it sends what only it has with the next edit on any device, or once it is updated. Builds before the compare, up to Build 26 as it came, miss what they missed before.
- **An older copy** brings back what was removed outright since, such as a practice history that only an older build had cleared. What was deleted after the copy and is on no device any more is there again, as not deleted.
- **Accepted: a cleared history that comes back with a restored backup.** If another device brings in sessions from elsewhere, as from a backup, after the cloud was lost and before the device that cleared the history is there again, the new cloud knows of nothing that was cleared. The same is so if a device whose clock is slow cleared the history shortly after a backup was restored, as its date is then the earlier one. Then the clearing is dropped as [one that is sent late](#cleared-practice-history), and what other devices still had of that history stays.
- **Accepted: a single column that is lost** is added again and filled by the cards and lists that are edited, or that a compare finds newer. The others keep its default there, and a new device gets that. No accident is known that would take a column alone.
- **Accepted: a lasting "no such column"**, which only a fault in a later build could cause, leaves one more mark in the cloud with each sync that fails. They are single short rows, and no other device is woken.
- **Not noticed:** if the lost part came only from a device that is gone. Then another device that had it sends it with its next compare, but for practice sessions, if the version has already passed the one that it knew. Nor by a phone that shares its mark with another one, if its last upload is lost and another device has noticed first: that raises the version by 1000, so the missing note says nothing. The phone then compares everything and sends what is missing, but not its practice sessions, which stay on it alone.
- **A hard sync** asks first (`requireKnownCloud()`), as it deletes what is on the device. With a cloud that was lost, or that cannot say so, it clears nothing.
- **Deleting the account** leaves the marks in place, so the other devices do not take the emptied cloud for a lost one.
- **A device without room** for its own notes leaves no mark and still sends.

**Random runs.** `yarn simulate:sync` lets three devices edit and sync in random order for a minute, with syncs cut off or not answered, two tabs, lost clouds and older copies. It fails if the three do not end up the same with everything there. Run it by hand after a change to the sync; CI does not.

- **What is in it:** notes, practice sessions and a history that is cleared, books, the page and the letter size of a book, a built-in list with the words studied in it and two of its settings, and a list of the user's own with its cards. One device restores a backup that lacks the row of that list, and some device may delete the recovered one: the real list has to be whole everywhere. All clocks are right. Edits of cards and of the user's own list, a list that is started over and hard syncs are not in it.
- **Choices are judged apart.** A size, a page, a setting or a studied word can be overwritten by two syncs at once, a late one or a lost cloud, as named under [the letter size](#the-letter-size-dbletter-sizests) and [built-in lists](#built-in-lists). So where only such a choice is wrong, the same edits run again one sync after the other and without a loss. If it is wrong then too, it counts as undone, and the script fails. If not, it is only counted.
- **Options.** `--seed <n> --runs 1` repeats one run and `--trace` tells what happened in it. `--no-loss` checks that no device takes a cloud for lost that is not. `--one-mark` sets the second device up from the backup of the first, so that both count in one [mark](#a-cloud-that-was-lost). `--beside <commit>` has the sync of that commit on the third device, such as the one of the last update over the air, in three of four runs: to the end, until the device gets the update, or until it gets it, loses it and gets it again. What such a build cannot do is only reported.
- **Beside OTA 48** (85218e50), if no cloud is lost, notes, sessions and texts of books are right in all of 897 runs, so a device that is updated and one that is not get along. That build still overwrites choices: one is undone in four of ten runs if it stays, and in one of ten if it gets the update. After a loss about one run in fourteen with it ends with a practice session missing or back.

#### Setting up the server

The first sync, and the first after an update that adds migrations, reads the columns of every remote table and sends one batch with the `CREATE` statements and only the `ALTER TABLE ... ADD COLUMN` statements whose column is missing. It then reads the tables back. Only if every column this device syncs is there does it write `columns_cache` and `remote_schema_version`; anything else fails the sync, and the next one starts over. After that it costs no request.

- **A backfill leaves `updated_at` alone.** Moved on, the rows of a device that comes back after months would win over every edit made on the others since.
- **Migrations must be repeatable.** A migration that reaches the server is either `CREATE ... IF NOT EXISTS` or a single `ALTER TABLE t ADD COLUMN c`. Triggers do not reach it: they date the edits of a device, and the server keeps the dates it is sent.
- **Only shared columns sync.** A column a newer app gave the server, or left in the local database before it was rolled back, is ignored by an older one.
- **Repair.** Builds before JTN-49 recorded set-up as done even when the network failed. A recorded column list that is short of a local column gives that away. The set-up runs again. For columns that had been left out, the device first sends its values where the server has a default for the same version of the row, and then takes the server's. Those rows move on by one millisecond, so that no real edit loses to them. A compare does the rest.
- **New columns.** A device that updates later than another takes the server's values for a new column before it sends anything. Its rows would otherwise carry defaults under the same date, which no compare can see and its next edit would send over the real values.

#### Requests that are not answered

Android sets no limit for a request, and a sync that waits for ever holds up every later sync, an import, a restore, a hard sync and the deletion of the account. So the client (`db/turso-client.ts`) gives a request up after two minutes, and longer the more it sends: one second for 20 KB. The limit is for each request, never for a sync, which may take as long as it needs. The next one goes on with what is still missing.

- **Why two minutes.** The largest answer is a list of 20,000 rows for the compare, however large the library: 2.3 MB, which gets through at 20 KB/s. A page of 1000 cards has 0.9 MB, and one of the 10,000 cards that `moveCardsInCloud()` lists at once 1.3 MB. What is sent has the time that 20 KB/s takes on top of the two minutes, whatever its size.
- **A long text comes in pieces** of 500,000 characters, 1.5 MB of Japanese, each a request of its own. As one request, a book above 2.4 MB was cut off at every try at 20 KB/s, which failed the whole sync and held back the texts after it. If the length changes between two pieces, an older build has replaced the text, and the next sync takes it from the start. A text with a NUL character comes whole, since SQLite counts no further than that.
- **What this leaves.** Below about 20 KB/s the largest list is cut off, and below 13 KB/s a full piece of Japanese text. So is a text with a NUL character that is above 2.4 MB at 20 KB/s. If an older build replaces a text between two pieces by another of the same length, a mix of both is stored.
- **It may still arrive**, even after the next sync has begun. So whatever is sent must do no harm when it comes late or twice: rows only replace older ones, a cleared practice history only up to its date, and only if none was brought in since, a text is stored only where there is none, and each batch raises `push_version` itself if it changed something. `db/sync-devices.test.ts` has random runs with requests that arrive later or never.
- **What the user sees.** The sync fails as one without a connection does (see [Offline resilience](#offline-resilience)), but the reason given is that the cloud did not answer in time.

#### Rows that cannot simply be written

One row must not stop the others, and on web a failed local statement also reloads the page, so known cases are looked for rather than caught:

- **A card in a list this device does not have.** The rows of built-in lists never sync and are made when [a page needs them](#built-in-lists), but cards in them do sync. The rows of a page that are stored with such a card are written with foreign keys off; the list turns up later under the same id. Pushes use the client's `migrate()`, which is `batch()` with foreign keys off, because libsql-server enforces them and never has that list.
- **The same confused kanji pair under two ids.** `idx_confusion_pairs_unique` allows one. The larger count is kept. A pair the server does not have takes the server's id, since an app that cannot settle a pair may hold it; the server is asked, because the reply to an earlier push may have been lost. Between two ids the server has, the smaller wins, so devices settling it at the same moment agree. The larger is deleted by the push that writes the smaller, if that has changed, and is kept in `losing_pairs` until that push succeeds. The merged pair is dated now, except in two cases. If this device has it like that already, with the newer date, it keeps that date, so that settling it again does not look like a change by the user. If the server has it like that already and never got this device's id, it keeps the server's date, as there is nothing to send. One known trade: a device that settles a deletion of its own but fails to send it has dated it now, and so it wins over a confusion that another device recorded in between. A server set up before March 2026 has the index too and refuses the second id; the push then asks for its row by pair.
- **Anything else a constraint refuses** is left out and reported to Sentry, by the sync once per launch and by the database wrapper each time. `INSERT OR IGNORE ... ON CONFLICT DO UPDATE` skips a new row that breaks a rule, but fails on an update that does, so that is caught, and on the server the batch goes again without it. The row is remembered by version (`refused_rows`) and tried again at the next compare, since it still differs. It does not raise `push_version`, so devices do not wake each other over it. More than 20 newly refused rows fail the sync, because then the fault is not in the rows.
- **Refusals are read back.** A new row that `OR IGNORE` skips looks like one this device has in a newer version: no error and nothing changed. So after each page the pull checks that this device holds what it wrote. A transaction that is lost fails the sync on both platforms, and the next one takes the rows again; see [Refused writes](#refused-writes).

#### Conflict resolution

**Mutable tables** (lists, list_entries, srs_cards, books, furigana_pins, user_kanji_notes, confusion_pairs, course_progress, built_in_lists): Last-Write-Wins (LWW) based on `updated_at` timestamp. Both pull and push use `INSERT ... ON CONFLICT DO UPDATE SET`, and only replace an older version — this avoids DELETE+INSERT cycles that break FK cascades and preserves local-only columns (like `raw_content`) that aren't part of the regular sync.

Rows with the same date count as the same version, and each side keeps its own. So what the app changes here without moving the date, as a migration does, stays; two edits made in the same millisecond stay apart until the next edit. The exception is a row that the push leaves out here, such as a card that lost its list: it gives way to the server's. A word of a built-in list does not, since the cloud can still have it under the list's old id, and there not even a newer one is taken, as `resendColumns()` can date it 1 ms later. Taken, it would leave the built-in list. The newer one does win if the cloud has the word in a list of the user's own, not marked as built in there.

**A date in the future** comes from a device whose clock was ahead, and until it has passed, an edit with the right time would lose to it. So each of these tables has a trigger, `<table>_after_future_date` (`db/user-migrations.ts`), that dates such an edit just after the row's own date, whichever code makes it. A table that is added to `MUTABLE_TABLES` needs one too (`db/future-dates.test.ts`).

- **When.** Only if the new date is earlier than the old one and the old one lies in the future. A write that leaves the date alone stays as it is, and so does any date that the app sets back on purpose, as long as the row's own is not in the future. If it is, the row keeps a date in the future: a starter book or a built-in list that nobody has touched then counts as touched.
- **By how much.** 50 ms, and the milliseconds of the edit's own date. The app dates its own changes 1 to 5 ms after the version seen, and takes up to 10 ms for the same version (`REPAIR_WINDOW_MS`). A card dated 5 ms later counts as only moved to another list (`MOVED_VERSION`), so an edit must not land there, also if the row was moved on by a few ms meanwhile. With 50 ms alone, two devices that each edit the row before they sync would give it the same date, and would stay apart. The date in the future no longer says which of the two edits came last. Each write moves it on by 50 to 1049 ms, so the device that saved the row more often tends to win, as with several page turns against one later one. Both devices still end up the same. The exception is a pair of edits whose dates end up equal, as after one edit on each with the same milliseconds, or for a card exactly 5 ms apart, which looks like a move to another list: about 3 in 1,000 such pairs of a card. Then the devices stay different until the next edit of that card. If the devices sync in between, the last edit stays.
- **Not covered.** An edit made before this device has heard of the version with the date in the future, which replaces the edit at the next sync, and any edit on a device with an older build. Nor a practice history that is cleared while sessions in it have such a date: see [Cleared practice history](#cleared-practice-history). The place in a list studied in order goes by when words were removed, so what [the dates cannot tell](#sequential-lists-libstudy-placets) of it holds for such a list until its date has passed.
- **If the update that brings the triggers is withdrawn.** They stay in the database, but whatever the older build writes to a list dated in the future, such as an answer or a new name, leaves the note of the place in a list studied in order with a date that the list does not get. Each earlier word removed after that, there or once the update is installed again, then moves the place on by one: 5 words studied and the first 2 removed, and 2 words are skipped. A place reached on this build stays right until such a write.
- **The first sync after that update** compares, as after any that adds migrations. So a practice history that was deleted offline on a build from before `sessions_cleared_until`, which noted nothing of it, comes back from the server if the device goes straight to this one. It did so before too once another device had sent something. Deleting it again clears it everywhere.

**Append-only tables** (review_logs, practice_events, practice_sessions, confusion_events, game_scores): `INSERT OR IGNORE` in both directions. Primary key ensures idempotency — no conflicts possible. Only `practice_sessions` goes to the cloud. Its cursor column is an expression, the time the session **ended**: syncs run during a session, so a row picked by its start time would already be behind the cursor when it is written.

**What one device removes while another uses it** (`test/two-device-deletions.test.ts`) ends the same on both, in any order. Nothing that was studied is deleted for it:

- **A word removed here and reviewed there since** stays out of the list. `cardsIn()` (`lib/list-scope.ts`) leaves its card out of sessions, counts and exports. The card keeps its progress and goes on if the word is added again. This is for the user's own lists: the words of a built-in one go only along with their list, until that is made anew.
- **A list deleted here and studied there since** comes back as a row, since studying in order writes it, but without its words. `isListShown()` leaves it out of the lists screen and the bookmark menu. It is known by its entries, which all have the one date of the deletion. So a list of one word does come back, empty, and so does one that lost a word on the other device that this one had not heard of. A list restored from a backup without words stays hidden if it had several when it was deleted. If a word was added to the list since, it is shown with that word.
- **A word added on both devices** is two rows of `list_entries`. After a compare, `mergeWordsAddedTwice()` (`db/added-twice.ts`) keeps the one that is last in the list, so that nobody studying it in order skips that word. The kept one is dated just after the newest of them, and the others just after themselves. What `lib/study-place.ts` had noted to ask again goes to the kept one. A device that has not yet heard of a word's double removes only the one it knows. Then the word stays, unless another device had already made them one. A damaged web database that was not repaired leaves a word as it is if one of its entries is held twice under one id, and all words if SQLite refuses a read or a change, so that the sync goes on.

A place in a list studied in order syncs as a count of words. If a word before it goes on one device, removed or as a double, while another that has not heard of that studies on and syncs the count, the count takes in one word too many, and that word waits until the list starts over.

An older build beside these goes on showing such a word, list or double as before.

#### Soft deletes

Mutable tables use `deleted_at IS NOT NULL` to mark deletions. The `deleted_at` timestamp syncs via the normal `updated_at` LWW mechanism. Queries throughout the app filter with `WHERE deleted_at IS NULL`.

#### Cleared practice history

Rows of `practice_sessions` are removed outright, so what tells the others is a date in the server's own `sync_meta`: `sessions_cleared_until`. It never goes back. `settleClearedHistory()` (`db/cleared-history.ts`) reads it at the start of every sync, in the request that reads `push_version`, so it costs none and needs no compare. `test/cleared-history.test.ts` covers what follows.

- **Clearing** (`deleteSelectedData()`) notes the time in `sessions_cleared_here`, unless the data never had an owner. If the owner was of another instance of Clerk, the note goes at the next sign-in. The next sync moves the server's date up to it and deletes the server's sessions that ended until then, in one batch. So a history cleared offline is cleared as well, also if a hard sync comes first. Until it is sent it counts as an unsent change, and one made after a hard sync was asked for stops that.
- **Every other device** deletes its sessions that ended until then, once for each date, whenever it next syncs. That includes those made offline before the clearing. One without room for that sends what it has all the same, and does it later, unless it has sessions to bring in (see below): those could go out under an id that is cleared. Those that ended after it stay and are sent. Answers (`practice_events`) never sync, so each device keeps its own.
- **Older builds** know no date. They keep their sessions, and can send some of them again, as the first sync after an update from such a build may do (`queueUnsentChanges()`). Those lie on the server, and are left out when sessions are fetched. Such a build that clears the history sets no date.
- **Sessions brought in from elsewhere** are spared by a clearing from before they were: those in a backup, and those a device had before its first sign-in. `sessions_added_here` holds their ids until the next sync. That gives the ones that the date does away with a new id, `spared:<date>:<id>`, which every device takes to be as recent as that date. So only these come back, everywhere, and the next clearing takes them too. The id is the same whichever device puts a session back. A restore reads such an id as the session's own, or one that is in two files would be there twice. An older build that still has the session may show it twice.
- **A clearing sent late.** The server notes in `sessions_added_at` when sessions were last brought in. A clearing made before that, but sent after it, is dropped as a whole, and the device that made it takes what the server has. For that it compares anew, not by what `foundBefore()` has kept. Otherwise it would take what was brought in since, which can be the only copy. This is so even if a new device signed in with one session of its own, or the file held only newer ones; the user then has to clear the history again. Both are checked and sent in one batch, as two devices can sync at the same moment, and as a batch that was given up can still arrive later. While the server refuses that batch, a sync fetches, and then fails with the reason before it sends anything.
- **Clocks.** The server's clock comes with the date. A device that is fast dates its clearing back by that much, and one that is slow keeps as much more of its own. A clearing by a slow device keeps its date, so what was studied elsewhere in the time that it is behind stays there, and so does what a fast device had sent in the time that it is ahead. No date is sent that is later than now. The time a request takes counts as a wrong clock too, as nothing tells them apart. That can leave a session that ended within those seconds before the clearing, but finishing one and then clearing the history takes longer. An answer that took over 5 seconds, as when a phone slept meanwhile, is asked for again, up to twice.
- **What a wrong clock can still cost.** A session made after the clearing goes if it was dated by a slow clock that was put right before the sync, if the clock of the clearing device was changed before its sync, or if a third device with a slow clock had already sent it. In the last case that device keeps it.
- **Sessions brought in on an older build are not spared.** It does not note them in `sessions_added_here`. So if a device restores a backup on such a build after the history was cleared, or signs in for the first time with sessions of its own, devices on this build never show those from before the date. They go from that device too when it is updated, as nothing tells them from sessions that were only never cleared there. What it had sent stays on the server, hidden. Restoring the file again after the update brings them back everywhere; after a first sign-in there may be no file.
- **An update that is withdrawn and installed again.** A device carries out each date only once, and notes that in `sessions_cleared_until`. What the older build fetches or restores in between is not looked at again. So cleared sessions can come back on that device alone and stay, and one that another device has put back can be there twice. A hard sync on that device puts it right, and so does the next clearing.

#### Push filters

Default/seeded data, and what is meant to stay on the device, is excluded from push:

- `lists`: `is_default = 0` — default kanji/vocab lists are seeded locally, and what the user changes in them goes through [`built_in_lists`](#built-in-lists)
- `list_entries`: `list_id NOT LIKE 'default-%'` — entries in default lists excluded
- `lists`, `list_entries`, `srs_cards`: nothing in a `_smart_*` or `_marked_*` list, and no card without a list. Deleting a list sets its cards' `list_id` to NULL, so that is what a finished review session leaves
- `books`: saved ones, default included, and those **removed** from the library. A previewed book has `saved = 0` too and stays local. A `removed_book:<id>` row in `sync_meta` tells them apart: `setBookSaved()` (`lib/saved-books.ts`) writes it, so always go through it, and before every sync, and once it has pulled, `noteRemovedBooks()` (`db/unsent-changes.ts`) writes it for any other unsaved book the server has, which another device removed. The limit on unsaved books skips a removal until it has been pushed

The starter book is seeded with a 1970 `updated_at` (`UNTOUCHED_DATE`), so it loses to any copy in the cloud, and is not pushed until it is changed, as by turning a page. Its text does not sync, so the library fills it in each time it is shown.

Built-in lists and the starter book had random ids until March 2026. `giveDefaultsFixedIds()` (`db/default-ids.ts`), the same on every platform, gives them fixed ones, in one transaction that never stops the launch. It runs once, and again after a hard sync, so it must be right for rows from the cloud too.

- **Two built-in lists of one name** become one. The one used last keeps its settings, its words in their order and the user's place, and gets the words that only the other has. All cards stay: `dropSpareCards()` drops the spare ones before a study session.
- **Two starter books on a device that has never synced**: one gets the fixed id, if possible one without a reading place. The other is dropped if it has no place and no pinned readings, and is then no longer marked as built in, so that it does not look like one the user deleted. Otherwise it stays under its own id as an ordinary book, which syncs with its text. A place never moves between ids, or two devices that know both would lose one.
- **Once the device has synced**, starter books stay as they are, since the cloud and other devices may know them by their ids. One that is renamed would come back, and one that is dropped may be the only one another device has. The library makes no other, also if the user deleted the one there was. If it made one because a hard sync had not brought the books back yet, that one goes at the next launch, as it was never sent, unless the other one was deleted.
- **Its changes are dated just after the version seen**, not today. What was read on another device since then wins.
- **Cards that move to a fixed id** are dated so too, by 5 ms (`MOVED_VERSION`) where any other such change to a card is dated by 1, and the next sync compares, since cards do sync though their list does not. Builds before JTN-87 left the date alone, so the cloud kept the old list id, and after a hard sync or on another device the cards were in no list. `moveCardsInCloud()` (`db/moved-cards.ts`) moves such cards in the cloud itself, with whatever review is the latest there. It knows what an old id stood for from the cards this device has moved, or from the row of the list, which the builds of 7 March 2026 sent. So it runs once per device before anything replaces the cards here, and if it fails, that sync or hard sync stops before it changes a card, and the next one tries again. While the server refuses the move, the tries in the background go on for ten minutes with what the first of them found there (`LastFound`, as after a compare), and only look again at what this device knows. Once such a move got through, that sync searches once more before it takes anything, for what came since. A device without room to note that all is moved goes on too, so that it can still send. It searches again as soon as it has room, or after ten minutes. A marked list that was made alone is left alone, as is one that is still here under its old id: the user's own, which old releases marked by its name, or one that has yet to get its fixed id. What this device knows is read past the indexes: in a damaged database one can have lost a row, and then the cards of a list of the user's own would move, or fail every sync. The search runs again after `giveDefaultsFixedIds()`. That runs with foreign keys off, since cards from the cloud can have a fixed id before their list does.
- **What a repair changed without a date** stays when a card has only been moved. A pulled card dated 5 ms after the one here brings its list and nothing else. Any other step, such as the 1 ms of a dropped spare card or of `resendColumns()`, brings the whole card.
- **Out of reach** are cards whose old list id nobody can explain: the cloud has no row of the list or only one that was made alone, and no device that updates still has the card in its built-in list, as when the only device has done a hard sync since. Those stay as they are. A device that has not updated can also send an old id again with a new review. That card is in no list on the others until that device updates too.

#### Column exclusions

`excludeCols` removes columns from the regular sync. These columns are never included in push/pull queries:

- `books.html_content` — generated HTML, re-created locally
- `books.raw_content` — large text content, synced via blob columns instead

#### Blob columns (`blobCols`)

Large columns that should sync once (not with every change to their row) are configured as `blobCols` on table entries in `MUTABLE_TABLES`. Unlike regular columns, blob columns are synced by presence — pushed when remote is missing the value, pulled when local is missing it.

```ts
// Example: push raw_content for non-default books the cloud has a row for, pull any that is missing
{
  name: "books",
  blobCols: {
    cols: ["raw_content"],
    filter: `is_default = 0 AND (saved = 1 OR raw_content IS NULL OR ${REMOVED_BOOK})`,
  },
}
```

This keeps progress updates lightweight (no megabytes re-pushed) while ensuring imported book content is available on all devices. The `filter` option restricts which rows participate — default books have content seeded locally so they don't need blob sync.

**Important for new INSERT/UPDATE statements:** Any INSERT into a synced table must set `updated_at` (or the table's `timestampCol`). If `updated_at` is NULL, the row will never sync (`NULL > timestamp` is always false in SQL). Similarly, any UPDATE that modifies synced columns must also update `updated_at`, or the change won't propagate to other devices. The date must be the time of the write: a row that keeps an older one, such as the date in an imported file, is not sent until the next compare, which a single device may never make.

#### Changes earlier builds never sent (`db/unsent-changes.ts`)

Once per install, before a sync, `queueUnsentChanges()` sends old practice sessions, and dates removed books now so that the sync picks them up. It asks the server first, and leaves a book alone if it was changed there since. Imported cards that never left the device go with the first compare. If another device has made a card for the same word since, both stay, as with any two cards made apart. Those builds did not note removed books either. One whose row is already gone looks as if it had been missed, so it returns to the library once.

#### Network error detection

`isNetworkError(err)` classifies fetch failures (CORS, DNS, connectivity) separately from application errors (auth, schema). Network errors are tried again silently, unless the user asked for the sync; application errors show an error banner (see "Offline resilience").

### Backup and restore (`lib/data-backup.ts`)

Settings exports the user tables to one JSON file and restores it; the recovery screen exports the same file from a database that may be damaged. `lib/data-backup.test.ts` fails when a schema column is neither backed up nor listed there with a reason.

The file of a large collection has over a hundred million characters, which as one string can be more than a phone has memory for. So `makeBackupFile()` reads the history 5,000 rows and the books one text at a time, and `makeFile()` writes each piece before it takes the next. With 160,000 answers that takes 30 MB of memory. A phone writes under another name and gives the file its own only when it is whole; a browser starts the download only then. An export that fails says why, and so does one cancelled in the share sheet of iOS. Android and browsers do not tell. `.jiten` files are written the same way, from `jsonPieces()`.

**A file is read in pieces too** (`lib/backup-reader.ts`), on a phone through a file handle and in a browser as parts of the blob. As one string a phone could not hold it: the engine allows 268 million characters, which an account of five years reaches, and the rows come on top. With 160,000 answers, a file of 101 MB, a restore needs 31 MB of memory instead of 311.

- **Once to the end before anything is written.** So a file that is cut off or damaged is refused, and changes nothing. All tables but the history stay in memory then, as lists, words and cards are looked at together. `review_logs` and `practice_events`, three quarters of the file, are only counted, and read again from their place in the file as it is their turn, within the transaction.
- **Two layouts.** Version 1 has each row as an object, and was indented until December 2026. Version 2 names the columns of a table once, which halves the file, and says how many rows each table has. The app reads both, and writes version 2 (`backupPieces()` in `lib/backup-file.ts`). `test/fixtures/backups/` has a file of each time, written by the app of that time.
- **A file of a newer app** says so, by its version, and asks for an update of the app. Builds before this check, up to OTA 49, only say "Invalid backup file format" to version 2, and change nothing either. So a backup made on this build cannot be restored on those.

A restore merges by the sync rule, newest `updated_at` wins, with one exception:

| Row in the backup | Row on this device         | After the restore                                                          |
| ----------------- | -------------------------- | -------------------------------------------------------------------------- |
| live or deleted   | absent or older            | as in the backup                                                           |
| live              | deleted later              | **comes back** as it was when deleted, dated so the cloud's deletion loses |
| live or deleted   | changed later, or the same | left alone, and counted as kept                                            |

- **Dates.** Within a minute of a sync that left this device with all the cloud had, a written row is dated now, because devices on a build before the compare only pull rows newer than their last sync. Otherwise the cloud may hold newer work, so the row keeps its date and the newest version wins the next sync; a deleted row that comes back is still dated now if its deletion had been uploaded, and just after the deletion if not. Either way that sync compares everything. Work uploaded in that minute, or not uploaded yet, can still lose to a row dated now; so can, after an offline restore, a change made on a device that had not heard of the deletion. A row not dated now may not reach devices on such a build that have already synced past its date.
- **Deletions elsewhere.** A deletion this install has not heard of wins the next sync; restoring again afterwards brings the row back. A deleted row carries the content of the device that deleted it, and comes back with that.
- **Seeded defaults.** A default list or book nobody has touched (`updated_at` is `created_at` or `UNTOUCHED_DATE`) counts as older than anything, on either side. In a backup so does a card dated `UNTOUCHED_DATE` that has no progress.
- **Built-in lists.** Each device makes them for itself and gives their words ids of its own, so a word is told by what it is (`list_id`, `entry_id`, `kanji_literal`). One that is here stays, in the order of the file if the place comes from there, one that is missing is added under a new id, as a sync may have brought the file's id under the list's old one, and one that was deleted here comes back if it is live in the file. Files with the random list ids from before March 2026, which the recovery screen can still write, are read as if they had the fixed ones; a list with a built-in name that was not made along with others is the user's own.
- **Built-in lists deleted in the file** stay on a device that has them. The app deletes them only all together (Delete Data), and makes them anew on the next visit to Lists or to one of them. A deletion from a file would not be followed by that, as the seeding flags here are set, so they would be gone for good.
- **Older files.** Before `deleted_at` was exported, a file did not say which rows were deleted. They come back, unless this device, or the cloud at the first sync, holds the same version marked deleted.
- **Cleared practice history** comes back on every device, as far as the file has it. See [Cleared practice history](#cleared-practice-history).
- **Sync.** Settings syncs before a restore, and runs it inside `withoutSync()`, so the two never write at once. Importing a list does too. If that sync fails, the restore goes ahead.
- **All or nothing.** A restore is one `writeForSure()` transaction. If it is cut off, fails or finds no room, the database is as it was, sync cursors included, and Settings says so. Single rows that the database refuses, such as a word of a built-in list that is missing, are left out and counted. So is anything in a table of the file that is no row.
- **Rows together.** One statement writes up to 100 rows. If it is refused, none of them is in, and each is tried by itself, which is where every rule for a single row applies. A row that needs more than being written, and any book, always goes by itself.
- **The app meanwhile.** What the app reads or saves waits until the restore is over, as for any `writeForSure()`, so a screen opened meanwhile loads after it. Sign Out is off meanwhile.
- **Another window.** A hand-over waits 5 seconds for a restore. A longer one, such as one of some hundred thousand rows, is undone if the user turns to another window, and both the restore and the saves waiting for it are reported as not done.
- **Damage.** One damaged page ends a query over the whole table: in a browser with an error, and on a phone without a word, as the driver gives the rows until then for all (see [Backup of a damaged database](#backup-of-a-damaged-database))

#### Backup of a damaged database

`readAroundDamage()` (`lib/read-around-damage.ts`) gives all rows that can be read, and says how many cannot.

- **Whether a query came to its end.** `readPart()` adds a row of NULLs after the last one. Without that the query broke off, whatever the driver says of it.
- **Around the damage.** What comes after the first damaged page is read by rowid in ever smaller parts, the largest first, with 4,000 reads at most for a table. An index only says where to cut, as it can lack rows that are there. Rows out of their turn come from a page that has the content of another one, and are not taken. One page costs the 20 to 40 rows that are on it, and an inner page some ten thousand.
- **How many are lost** comes from the index of the table that knows of the most rows: those of its rowids that were not read. A table that was read to its end is compared with its smallest index, by the number and the sum of its rowids. The settings and the recovery screen say it, such as "37 of 54,758 reviews" (`describeUnread()`). Without such an index, or if it lacks rows itself, they say "some reviews". What cannot be noticed: bytes changed within a row, and a page with an older state of the same rows. `failed` in the file has the tables, such as `some review_logs`.
- **Books.** Most of a book's row lies behind its text, so a damaged text takes the row with it. The book then comes from `idx_books_library`, with its place and without its text.
- **A file that was cut off** is shorter than its first page says, and SQLite reads nothing of it. With `writable_schema` on, the engine of the phones reads what is left. Only the recovery screen does so (`rescueBackupFile()`), where nothing else can write meanwhile. It is then set to RESET, as OFF alone leaves the connection as if there were no tables.
- **A list whose own row is lost.** Its words are in the file. A restore puts them into a list called "Recovered list", unless the file or the device has the list (`withRecoveredLists()`), and the summary names it. One that is deleted on the device counts only if it is in the file, as the words would come back where nobody sees them. The list, its words, their cards and the reviews of those get ids of their own, `recovered-`, the id in the file and `_`. So it is a list like any other, and whatever is done to it, on any build, leaves the real one alone. If a sync or another file brings that later, both are there until the user deletes one. The same file fills the same list again, also after it was deleted. The answers in `practice_events` stay with the real list, so the statistics of the recovered one have only the FSRS reviews of before. Built-in lists and those of the course are not made this way, nor temporary ones. Such a file can hold a row twice, of which a restore takes the one changed last.

**Lists doubled by earlier restores.** From October to December 2026 a restore put the words of a file beside those of the built-in lists here. `dropDoubledWords()` (`lib/doubled-words.ts`) leaves one of each whenever the built-in lists are [checked](#built-in-lists), before anything is seeded; the check takes a few milliseconds. No card is touched. The place stays at the word that `study_place` notes. Builds before 28 December 2026 made no note, and the count alone does not say whether it was made before or after the doubling. In a list of words `countInWords()` settles it by the flashcard answers in `practice_events`: a word never answered was not passed. Kanji answers were not logged before 29 December 2026 and are left out of this, as the first few of them would say that all other kanji were never answered. So in the kanji and RTK lists, as in any list without such answers, the count stays unless it is beyond the last word. Someone who studied one of those in order while it was doubled skips words, and so does someone who had been through a list of words once and started over. A restore reads the place in a file from a doubled device by the same rule.

### Sync provider (`db/sync-provider.tsx`)

Orchestrates when and how sync runs. Exposes `useSync()` hook with:

- `syncStatus` — `"disabled" | "idle" | "syncing" | "error"`
- `triggerSync(compareNow?)` — pass `true` when the user asked for the sync, so that it does not wait for the ten minutes between compares and says so if there is no connection. Resolves with the result of the sync that covers the request, also if it had to be queued, so never await it inside `withoutSync()`
- `markDirty()` — marks data as changed, persists `sync_dirty` flag to `sync_meta`
- `noteClock()` — for a change that a later `markDirty()` announces: notes only [a clock that was set back](#comparing). The study screen calls it after every answer, also a changed or undone one, but `markDirty()` only for the first and at the end, and when a list studied in order starts over. For every answer that would sync every 30 seconds: 60 requests instead of 6 in a session of 100 answers and ten minutes
- `replaceWithCloud({ signal, mayLose }?)` — clears this device and downloads everything again, if the cloud answers; see [Hard Sync](#hard-sync-componentshardsyncmodaltsx)
- `withoutSync(task)` — waits for a running sync, then runs `task` with none until it is over. For anything that rewrites what a sync reads
- `isSilentSync` — true when the current sync should not show progress UI

#### Sync trigger rules

The sync system follows these rules exactly:

1. **Dirty flag** — `markDirty()` persists `sync_dirty=1` to `sync_meta` (survives app kills). On app background/unmount, if dirty, a silent sync is attempted. If it fails (e.g. not enough time), the flag persists and triggers a visible sync on next app load.
2. **Sync loop** — A single `setInterval` at `SYNC_INTERVAL_MS` (30s). Each tick increments a counter. If dirty, or if the last sync did not get through, syncs silently. Every `FORCE_SYNC_EVERY_N` ticks (10 = 5 min), syncs unconditionally (catches remote-only changes). Both constants are factored out at the top of the file.
3. **Visible sync triggers** — Importing, creating, or deleting lists/books calls `triggerSync()` for immediate visible sync.
4. **markDirty actions** — Adding/removing a word from a list, changing ebook page (scroll), finishing a game, rating an SRS card, saving kanji notes, changing flashcard settings, clearing SRS statistics, renaming a list.
5. **Foreground handler** — On app return to foreground: if dirty OR elapsed since last sync >= `SYNC_INTERVAL_MS`, visible sync. Otherwise skip. A last sync in the future, as after the clock was set back, counts as long ago.
6. **Background handler** — On app going to background: if dirty, attempt silent sync (fire-and-forget).
7. **Any sync clears dirty** — After any successful sync (loop, explicit, foreground), `dirtyRef` and persisted `sync_dirty` are cleared, unless something was marked changed while it ran.
8. **A sync resets the loop timer** — After a success, and after a failure that was announced so that its banner stays for its 15 seconds, `resetInterval()` restarts the loop countdown and resets the tick counter.
9. **App load** — Init effect checks persisted `sync_dirty` flag (→ visible sync) and `last_sync_at` elapsed time (→ visible sync if > `SYNC_INTERVAL_MS`, or if it lies in the future).
10. **Size-1 queue** — If a sync is in progress, exactly one more can be queued. `asked` is sticky-true, `silent` is sticky-false. Queue drains in `finally`, or most often shares the failure of a sync that found no connection.

#### What calls what

| Action                            | Function                       | Visible?      |
| --------------------------------- | ------------------------------ | ------------- |
| Import/create/delete list or book | `triggerSync()`                | Yes           |
| Add/remove word from list         | `markDirty()`                  | No (deferred) |
| Change ebook page / scroll        | `markDirty()`                  | No (deferred) |
| Finish a game                     | `markDirty()`                  | No (deferred) |
| Rate SRS card                     | `markDirty()`                  | No (deferred) |
| Save kanji note                   | `markDirty()`                  | No (deferred) |
| Change flashcard settings         | `markDirty()`                  | No (deferred) |
| Clear SRS statistics              | `markDirty()`                  | No (deferred) |
| Rename list                       | `markDirty()`                  | No (deferred) |
| Manual sync (settings)            | `triggerSync(true)`            | Yes           |
| Delete data modal                 | `triggerSync()`                | Yes           |
| Hard sync, Use Cloud Data         | `replaceWithCloud()`           | Yes           |
| Loop tick (dirty, or a retry)     | `doSync({ silent: true })`     | No            |
| Loop tick (force, every Nth)      | `doSync({ silent: true })`     | No            |
| Return to foreground              | `doSync({ compareNow: true })` | Yes           |
| Go to background (dirty)          | `doSync({ silent: true })`     | No            |

#### Writes that don't need sync

- `review_marks` — intentionally local (temp session UI flags)
- `seed-default-lists.ts` — deterministic seeding, excluded from push by filters (`is_default`, `list_id NOT LIKE 'default-%'`)
- `app_flags` — local seeding state, and the word a sequential list is at (its count, `lists.study_position`, does sync)
- `last_confusion_check` — local optimization flag

#### Silent sync

Loop and background syncs pass `silent: true` to suppress the progress banner. Foreground return, imports, deletes, and manual syncs show the progress UI. An error shows regardless of the silent flag, but the loop does not repeat one that was already announced (see "Offline resilience").

#### Sync queue

A length-1 queue handles overlapping sync requests. The loop queues nothing: a tick during a sync is skipped. If a sync is in progress when another request arrives:

- The request is queued (not dropped), and its promise settles with the queued sync's result
- `asked` is sticky-true: if the user asked for either, they are told if there is no connection
- `silent` is sticky-false: if either request is non-silent, the dequeued sync shows UI

The queue drains in the `finally` block after the current sync completes. If that sync found no connection, the queued one shares its result instead of being tried at once: it would most likely fail too, and take away what the user was told. But it is tried if the user waits for it and did not for the first, as when they press Sync Now, or come back to the app, during a sync of the loop.

#### Offline resilience

A sync that finds no connection, or gets no token for the account's database, is tried again at every tick of the loop (30s) until one gets through, also if nothing changed here. The token is asked for by the sync itself, so failing to get one is a failed sync like any other. It gets 10 seconds, as Clerk goes on trying for minutes, and holds up nothing that waits in `withoutSync()`. A token that comes later is stored for the next try. A new account needs this if its database cannot be made at once.

If the server refuses the token in use and no new one can be had, the sync fails with the reason for that, and is tried again at every tick too. A server that gave none is asked at most once a minute, as described under [Turso client](#turso-client-dbturso-clientts).

- No connection, which includes a request that timed out and Clerk giving no session token at the start of a sync: silent, except for a sync the user asked for (Sync Now, a refresh, a hard sync)
- No access to the account's database yet: announced only if the next try fails too, so that the wait for a new account's database is not reported as a failure
- Anything else, a refused token included: the error banner, for 15 seconds

A silent sync that fails for the same reason as the last one does not announce it again. A sync the user asked for always says why it failed. Settings shows the latest reason under Sync Now until a sync gets through. Only the first of these tries compares at once, since that can read the whole library; the others leave it to the ten minutes between compares.

Until a first sync has got through, somebody who has just signed in sees none of the account's data. So after a failure the first page of each tab says that it is still to come, with a button to try now (`components/FirstSyncNotice.tsx`, `isFirstSyncLate` of the sync provider). That covers a hard sync that cleared the device and could not download. The wait for a new account's database is left out as above, and so is an account that has nothing elsewhere (`lib/nothing-elsewhere.ts`): one that was made on this device, or for which the server has said `no_database`. That is kept for the next start, until a sync with the cloud is complete. The notice ends once the download is through (`onAllPulled` of `sync()`), which `has_pulled_all` in `sync_meta` keeps: a full cloud can refuse the upload for good.

No external dependencies (NetInfo). Nothing remembers being offline: each tick finds out for itself.

#### An account without a database

Before a sync connects it asks `needsCloud()` (`db/unsent-changes.ts`): whether this device has a row that a first compare would send, whatever its date, may hold something else unsent, or has ever synced. If not, no database is made for the account, and without one the sync ends as if it had found nothing new. It looks again like any other sync, so what another device sends arrives as always. `last_sync_completed_at` is not stored then, as there is no cloud that has anything. A device that has synced always gets a database, since it may be all that can fill a new one if the old one is gone. Deleting such an account makes none either.

#### A cloud without room

The server can have no database for an account, or give no access to one that holds more than it may, which waiting does not end (`sync_unavailable`), and the database can refuse reads or writes until the month is over (`BLOCKED`, the host's word). Either way the app goes on without the sync and keeps everything, and says "Syncing is not available at the moment" once, at a moment when the app is in view. Settings says it for as long as it lasts. It asks again after a minute, and then waits twice as long each time, up to 6 hours (`db/sync-backoff.ts`). That is kept in `sync_meta`, so that a start of the app or a return to it neither asks sooner nor says it again. Whoever asks for a sync gets a try at once, and the answer. The first sync that gets through sends all that waited, and ends it. A try to delete the account that gets through to the cloud ends the waiting too. `test/cloud-without-room.test.tsx` has a cloud that refuses.

#### Account change detection

On mount, compares current `userId` against the owner of the data on the device. An owner from another instance of Clerk is none:

| Scenario                     | Action                                                    |
| ---------------------------- | --------------------------------------------------------- |
| Same user                    | Proceed to sync                                           |
| First sign-in, no local data | Save user, proceed                                        |
| First sign-in, has user data | Prompt: merge / use cloud, the latter confirmed once more |
| Different user               | Prompt: wipe local data or sign out                       |
| Not confirmed, not the owner | As signed out: no prompt, no owner noted, no sync         |

All accounts on a device share one `user.db`, so nothing of one account may reach the next (`test/account-switch.test.tsx`, both platforms):

- **The database says whose it is.** `sync_meta.data_owner` holds the user id and the instance of Clerk it is from, as `<user id>@<host>`, read with `getDataOwner(db)` (`db/data-owner.ts`). It is null until the first sign-in, stays through a sign-out and through `wipeAccountData()`, and changes only when the user has agreed, with `changeDataOwner()`: in one transaction with the wipe, or with what the first sign-in's choice clears ([`writeForSure()`](#refused-writes)). Deleting the account clears it. Every sync checks it before it asks the server for anything, and fails if the data is another account's. Code that sends or replaces rows can do the same with nothing but the database.
- **Nothing is asked or noted before Clerk's server has confirmed the account** (`useIsAccountConfirmed()` in `lib/auth.tsx`). Its known owner goes on at once, so a start without a connection needs no answer. For anybody else the app goes on as if signed out, with the data at hand and sync off. On confirmation the check runs again, and every screen starts afresh.
- **An owner of another instance is no owner.** The account does not exist in this one, so nobody could sign in to it and send its data. The data is local then, and the next sign-in goes as a first one does, with its question. So does a record that names no instance: builds before that wrote the user id alone, those before JTN-54 in AsyncStorage, and `local` if the session ended while a question about the data was open. As the data can be another account's, the user is then also asked if there is only what `hasLocalData()` passes over (`mayBeAnothers()`): marked words, associations, readings chosen in books, practice history, games, confused words, progress in built-in lists, the course or the starter book, and rows marked deleted, which keep their content.
- **Data that gets an owner is new to the account's cloud** (`beginWithCloud()`). All that `sync_meta` says of an earlier cloud goes, in the same transaction as the choice: how the server is set up, what was sent, compared, refused or moved there, and what it had yet to hear. `forgetCloud()` names what stays, not what goes, so a new note is forgotten too. The first sync then sets the server up, compares, and sends every row whatever its date, those marked deleted too. Which books were removed (`removed_book:<id>`) stays noted, or they would not go to the cloud, and another device would bring them back. A second device with the same data has the same ids, so nothing is there twice, and of two versions the later one stays.
- **Practice sessions then count as brought in**, so no history that the account cleared before takes them. One that was put back after a clearing gets its own id again, as another device may have it under that. A clearing is not carried over: if one device cleared the history and another had yet to hear of it, the sessions of the other one come back.
- **What remains.** If the built-in books of an old installation had yet to get their fixed ids (`giveDefaultsFixedIds()`), and the first sync fails before the app is started again, the starter book can be there twice. Either can be deleted.
- **One mount per account.** `app/_layout.tsx` gives `UserDatabaseProvider` the user id as its `key`. The database handle, the sync state and every screen below start afresh, and the user's place in the navigation is kept.
- **A handle ends with its account.** Native closes its connection. Web keeps one connection for all accounts, so `user-provider.web.tsx` gives each account a handle that fails in the same way once the account has left. A sync or import still running can then write nothing. On both a transaction under way ends first, and then the saves that waited for it. The next account's handle waits for all that, about 3 seconds for a list of 3,000 words. After half a second the banner says why (`db/last-account.ts`), and after 30 the notice of a library that does not open. The database recovery screen, which replaces the whole app, has a handle of its own on web, so that it can still back up.
- **A database whose opening fails is told.** Without one every page would wait for ever: the lists that are still in memory are shown, and none of them opens. Web tries again while another tab keeps the files, and then says that it does. A phone tries twice more and then shows the recovery screen, with "Try Again" in front, as what was in its way may have gone. Both stand in front of the app (`CoverApp`), which stays mounted: a navigator that goes forgets its page, and an article that was shared and waits for the library would be lost. After "Dismiss" the dictionary still works, and a tap that needs the user's database says that it is not open. An opening that does not end is told after 30 seconds ([a library that does not open](#sync-ui-componentsbackgrounddownloadbannertsx)), and a shared article says after ten that it is not saved yet.
- **A reset asks first,** and says what is lost by what is known of the last sync. "Back Up Data" stands above it wherever anything can be read, and the reset is not there before that is known, or while a backup runs. On a phone the screen has a connection of its own for that (`db/phone-recovery.ts`), as the app's ends with its pages. If there is no room there is no reset either: the data is sound. A phone's driver drops SQLite's reason, so there less than 50 MB of free space counts as none.
- **A reset on a phone** does not delete the database. It renames `user.db`, with its journals, to `user-newly-aside.db` in the same folder (`db/put-aside.ts`), and once the new database has opened, that becomes `user-aside.db` in the place of an older one. So there is one copy, of the last database that was reset. The database itself is renamed last, so that an app that is killed on the way loses no journal: the next start puts them back, or goes on. There is no button for the copy: to get one back, an update has to rename `user-aside.db` and its `-wal`, `-shm` and `-journal` to `user.db` before the database is opened. Files of op-sqlite are in `Library` on iOS and in the folder `databases` of the app on Android, not where expo-sqlite looks. Whoever deletes the account or all data, or clears the device for another account, deletes the copy too. Whoever takes the data of the cloud in the place of what is here at a first sign-in keeps it, as that question comes right after a reset. On Android 7 a file is renamed by copying it, so an app that is killed in the middle of that can leave both, and a journal at the other name.
- **A hand-over to another window is not an account change.** The handle then lasts until the databases close, so that its work can finish, and the screens go. When the databases come back everything is mounted again, and the owner is checked as after any start. So an account that changed meanwhile gets the question then.
- **One check for a database that is gone**, `isClosedUserDbConnectionError()`: its account has left, or another window has it. Work made of many statements, such as a restore, must stop on it instead of counting each row as refused. What an import does after its transaction can fail with it too, and the import is then stored all the same.
- **The questions are a page, not a dialog.** `AccountQuestion` draws them over the screens, which are out of reach until the answer is carried out: they have no database yet, and would look empty or load for ever. A `Modal` would get lost on iOS. That refuses to present one while the sheet of the sign-in or sign-up page is there, also on its way out, and React Native takes it for shown: no `onShow`, no second try. An alert has a window of its own, so "Different account" can still be one, with a button on the page behind it that asks again.
- **No screen has a database that is not its account's.** `SyncProvider` passes `useUserDb()` on as null until the owner is known to be this user, by the check or by the answer to its question. Before Clerk's server has confirmed the account it is that of a device on which nobody is signed in.
- **The prompt says when changes may be lost.** `hasUnsentChanges()` looks for rows newer than `last_pushed_at` by the push's own filters, for rows the server refused, for a sync that ended before the book texts, which go last, and for a device that has not compared since an update. Declining signs out and keeps everything, so that the other account can sign in again and upload it. History that never leaves the device (`LOCAL_APPEND_TABLES` other than `practice_sessions`) is not counted.
- **A wipe or sign-out that fails** has the question asked again, with the reason, and so has a first sign-in's choice. If that failed only after it was carried out (`getDataOwner()` says so), it is not asked again. This covers writes the native driver [refuses](#refused-writes). If a first owner cannot be recorded, as on a full device, that is tried again every 30 seconds, and the screens get the database once it has worked.
- **The wipe covers every table** (`wipeAccountData()`), with what never leaves the device, such as the words marked for review. A refresh from the cloud by the same user (`resetLocalUserData()`) keeps those.
- **Deleting the account** ("Delete Account" in Settings, `deleteWholeAccount()` in `components/DeleteAccountModal.tsx`, `lib/delete-account.ts`) goes in this order, inside `withoutSync()`, and each step only follows if the one before has worked:
  1. `check()` asks Clerk's server for a new session token, not its own copy, and whether users may delete themselves. Clerk only deletes an account within 10 minutes of a sign-in, so the token's claim `fva` must not say that the last one was more than 5 minutes ago. Otherwise the dialog asks for the password, or for a code that goes to the account's email address (`askOwner()`), and begins again once Clerk's server has taken it, which renews `fva`. Clerk names which of the two the account has: one made with Apple or Google has only the code. That is for the account that was asked about, whoever is signed in by then. Where there is neither, the user is asked to sign out and in again, which clears nothing on the device. A token that says nothing of it leaves that to the server in step 3. If any of this fails, as without a connection, nothing has been touched.
  2. `clearCloud()` removes the rows for good and looks whether any are left (`emptyCloud()` in `db/empty-cloud.ts`): from every table a server is set up with, so also what early builds sent. The server's own `sync_meta` stays, without the ids in the [notes of changed rows](#comparing), and so does the database itself. If this fails, the account stays, and so does the data on the device. Only if the cloud is not available at the moment does it go on all the same, since that can last for weeks: the server gives no access (`sync_unavailable`), or the host refuses reads or writes (`BLOCKED`). The rows then go with the database, which the server deletes when Clerk tells it of the deletion. The user is told that.
  3. The device is cleared and the account deleted in one transaction, the account last, with 30 seconds for the request. If that fails, the transaction is undone, so the device still has everything while the cloud may have nothing, and the user is told so. `takeNothingAsSent()`, stored before the cloud is touched, has a later sync send it all again, unless the user tries again first.
  - **Whether the account is gone.** Clerk's `user.delete()` also ends without an error if the request failed on a phone, or in a browser that is offline. So it counts as done only if it ended without an error, Clerk's server knew the session just before, nobody signed out meanwhile, and the user or the session is gone afterwards. The dialog cannot be closed until then. If the server refuses, the account is still there, and the user reads why. What the cloud lacks is then sent again within half a minute. If the cloud was not available, or the server then gives no access, that waits as any sync does, see [A cloud without room](#a-cloud-without-room). Anything else is unclear (`UnclearAccountError`), also a session that has ended: the user is told so, and the device keeps its data.
  - **No sync for five minutes** after the rows were to go from the cloud, and again from just before the account is asked to go (`db/sync-pause.ts`), unless Clerk refuses. It is kept in the database, so it also holds after a restart and in another window. A sync before a late request arrives would compare and take the cloud to have it all, and one before a late deletion would send the data of an account that is about to go.
  - **After that a sync has to connect anew**, with a new session token, which only an account that still exists gets. Nothing connects during the pause but another try to delete the account, and a connection asked for before the pause is not used. If the account is deleted later than those five minutes after an unclear answer, and the device has synced by then, what it sent goes with the database.
  - **What stays on the device.** If the app ends just after the account is gone, or the outcome was unclear, the device keeps the data and the note of whose it is. The next account to sign in is asked before it goes.
  - **Other devices** hear nothing of it, as the server's version stays the same: a new one would have them compare and send everything again. A device that is still signed in keeps its data, sends what is changed on it, and sends all of it only with its next compare of everything, which is once a week and only if yet another device has sent something. That ends when Clerk ends its session.
  - **Late requests.** The statements that remove the rows carry a date by the server's clock, two minutes on, after which they do nothing. So one that arrives later than that cannot empty the cloud after all.

"Use cloud" at a first sign-in asks once more before it deletes what is on the device, since the cloud of a new account is empty. Both pages of that question have a way out: to sign out, which changes nothing on the device or in the cloud, so the next sign-in asks again. The second leads back to the first. The "merge" option proceeds with normal LWW + append sync — local and remote data coexist, with conflicts resolved by timestamp. There is no "use local": it left the same rows as "merge", though in the refresh dialog it also compared everything and sent practice sessions again, and replacing the cloud's data would delete it on every other device. `hasLocalData()` excludes default/seeded lists and books so they don't falsely trigger the prompt.

### Sync metadata (`sync_meta` table)

| Key                       | Purpose                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| `last_sync_completed_at`  | ISO timestamp of last successful sync                                                            |
| `compared_at_version`     | The server's version when this device last knew all it holds                                     |
| `compared_at`             | When it last compared                                                                            |
| `compared_at_tag`         | The last version known with a [note of changed rows](#comparing), and the tag of that note       |
| `compared_whole_at`       | When it last compared everything                                                                 |
| `has_pulled_all`          | `"1"` once this device has had all that the cloud had                                            |
| `last_pushed_at`          | Edits since then go with the next push                                                           |
| `last_pulled_at`          | When this device last held all that the server had                                               |
| `last_seen_push_version`  | As older builds use it, for a rollback                                                           |
| `remote_schema_version`   | Last remote migration confirmed on the server                                                    |
| `columns_cache`           | Columns both sides have, by table (JSON)                                                         |
| `sync_paused_until`       | No sync before that, after an account deletion began                                             |
| `sync_unavailable`        | When to ask [a cloud without room](#a-cloud-without-room) again, and whether that was told       |
| `refused_rows`            | Versions of rows one side would not take (JSON)                                                  |
| `losing_pairs`            | Ids to delete with the next push (JSON)                                                          |
| `data_owner`              | Whose the local data is: `<user id>@<host of Clerk>`                                             |
| `sync_dirty`              | `"1"` if unsaved changes exist since last sync                                                   |
| `removed_book:<id>`       | Taken out of the library, here or elsewhere                                                      |
| `letter_size:<id>`        | When the letter size of a book was chosen here, or noted, until the cloud has it                 |
| `letter_size_unsure:<id>` | The version of a book whose letter size got there, if it was dated here since                    |
| `letter_sizes_noted`      | `1` if each size that the cloud did not have is noted, or after a restore the books left (JSON)  |
| `unsent_changes_queued`   | `queueUnsentChanges()` has run                                                                   |
| `cards_moved_in_cloud`    | `moveCardsInCloud()` has run. Empty means not yet                                                |
| `mark_in_cloud`           | The key in the cloud that counts its pushes, the count known, and the last one's version and tag |
| `last_change_stored`      | The mark of the last `writeForSure()`                                                            |
| `sessions_cleared_until`  | The server's date that this device last carried out                                              |
| `sessions_cleared_here`   | When the practice history was cleared here, until it is sent                                     |
| `sessions_added_here`     | Sessions from a backup or before the first sign-in, and when                                     |

### Background downloads and sync ordering

Background downloads are deferred until the first sync attempt completes. This ensures sync data is available before large downloads begin. Managed via `triggerBackgroundDownloads()` in the database provider, gated on `syncStatus` transitioning to `idle` or `error` with a non-null `lastSyncAt` or `lastError`. The sync provider uses a `bgDownloadsTriggered` ref to ensure it only fires once per mount.

They also need the manifest, which nothing else waits for: an installed dictionary is opened at once, and what is published is asked at the same time (`askForManifest()`). The request, its body included, ends after 15 seconds. Without an answer the next return to the app asks again, and the downloads start whenever the manifest arrives.

The download queue runs sequentially in priority order:

1. **Full dictionary** — replaces the mini DB with the complete dictionary (~49MB compressed). Opens the new DB before it lets go of the old one, to avoid a null-flash. An open under way ends before the file is replaced on web, and one that starts later reads the new file, so only a small one that is in use is replaced. `dict-db-full` in AsyncStorage is set once the file is stored, before it is opened.

   On a phone the small file stays beside it, as old as it was, while the version on record becomes that of the full one. If the full file is lost, the small one answers for itself at the next start (`noteSmallVersion()`, from its `dict_meta`): it gets the offer of an update. A full file that is there and does not open is not given up: the small one opens that time, the full one is fetched anew beside it as if it were missing, and the next start tries the old one again.

2. **Course** — only with its flag (~5MB), and beside the next ones if the flag comes later. Without Wi-Fi Learn offers to fetch it now, and then it comes alone; see [the course file](#the-course-file)
3. **Audio** — word pronunciation MP3s (~190MB). It has a version of its own (`manifest.audioVersion`), so an update of the dictionary leaves it alone. A manifest without one is from before that, and means the first audio (`FIRST_AUDIO_VERSION`, 23). Builds from then stored the dictionary's version with it, so changed audio takes a number above both. Builds before JTN-140 stored `DICT_VERSION`, under another key, so `getAudioVersion()` takes what they stored for 23 at most. Newer audio is not taken while an update of the dictionary is on offer, but with it.

   **On the website a page fetches only the recordings that it plays**, once its manifest has `audioPacks` (`lib/recordings.ts`): a pack of about 16 words, 127 KB, which stays in IndexedDB. The file with all of them, 198 MB, came with every first visit before and was copied into memory at each start.
   - **Who has a recording** the dictionary says: the common words, and no others.
   - **What plays by itself** in study and games is fetched for the word in view and the next one (`usePrepareRecordings()`), as the sound would come late.
   - **Without a connection** what was played before still plays. For the rest the button shows a crossed-out speaker each time, and a dialog says why once, until a pack could be fetched again. What plays by itself stays silent, also if it comes after more than two seconds, when the next word may be there.
   - **Whoever has the whole file** goes on with it, though no newer one is fetched, and can delete it in Settings, also if it does not open. Until it is known whether that is there, no pack is fetched.
   - **Another address** for the packs means other recordings, and those that were kept are dropped. Without `audioPacks` in the manifest the whole file is fetched as before.

4. **Strokes** — kanji stroke order data (~10MB)
5. **Extended** — synonyms and names (~110MB)

On native, every tier is installed by `installDbFile()` (`db/install-db-file.ts`): the bytes go to `<name>.db.download` beside the installed file, which is replaced only once the download has completed with a 200 and is a whole database. A failed update therefore leaves the working database alone, and an update needs room for both files. `openDbFile()` opens each on a connection of its own: by default expo-sqlite hands a second open of a path the first connection, which goes on reading the file that was replaced. And with `finalizeUnusedStatementsBeforeClosing: false`: otherwise a close, also the one at a reload of the app, first ends every statement of the connection. Full-text search keeps some of its own, which the `quick_check` below makes too, and ends them again as the database closes, which crashes the app. So whoever prepares a statement has to end it, as `getAllAsync()` and its like do.

On web a download from which nothing comes for 30 seconds fails (`fetchBody()`), so that it can be tried again.

**A file in parts, on web.** A manifest can give an address that ends in `#parts=26214400`. The file is then cut after so many bytes each, and lies there as `<address>.0`, `<address>.1` and so on, since [the website's host](#the-websites-host) takes none over 25 MiB. `partsOf()` in `lib/file-parts.ts` reads that, and `fetchChunks()` joins them.

- Each part has to have exactly its length, and the whole has to pass the check of any other file (below). A missing or cut part never passes.
- If one fails, those before it stay in memory, and the next try goes on at that part, unless another download of it, or of the other dictionary (small or full), ran meanwhile. A reload starts over, unless the browser still has them in its own cache.
- A refused part is asked again by itself, as below.
- An address without that ending is of a whole file, as in the manifest on GitHub, which phones use. They cannot read one in parts.

A server that refuses the manifest or a file with 403, 429 or a 5xx is asked up to twice more, after 3 and 8 seconds, or after its `retry-after` if that is at most a minute (`askAgainIfRefused()` in `lib/ask-again.ts`). GitHub says five minutes and often answers the next request, so a longer one is not waited for. A browser does not let the page read that header. After the third refusal the user is told why, with "Retry". Whoever asks keeps its claim while it waits, so a return to the app does not start the same download beside it.

A start waits 5 seconds at most for a newer version of the app (`fallbackToCacheTimeout` in `app.config.js`, which only a new build changes), with the splash screen. One that comes later is stored and opens as below.

A newer version of the app that is found at a start is loaded and opened at once (`lib/app-update.ts`), which starts the app anew. Not while the first screen waits for a dictionary (`isFirstDownloadRunning()`), as that download would begin again from zero: the version is stored by then, and expo-updates opens it at the next start by itself. Nothing notes that it waited, so no start after that can go on waiting.

"Whole" is told from SQLite's header, on every platform (`requireWholeDatabase()`): it holds the size in pages, so neither the sign-in page of a network nor a file that was cut off passes. Such a download is tried again on the next return to the app.

**A file of the right size can be damaged inside.** A phone has SQLite read all of a download (`PRAGMA quick_check`) before it takes the place of the installed one. That finds what harms the structure of the file. It does not find all that is lost inside of a recording or a drawing: of 150 copies of the recordings with a page of zeros it let 71 pass, and SQLite reads those without an error. Only a checksum would find them. It takes 1.2 seconds for the full dictionary on a busy computer. A browser does not check, as it would hold the file in memory twice. Damage that SQLite notices when the file is opened or read later: a damaged dictionary is told to the user (below). Of the recordings, the strokes, the extended data and the course it is noted (`noteDamaged()`), and the next run of the background downloads fetches the file anew, on a phone on Wi-Fi as ever. Until then it stays in use, as most of it can be read. That is done once for each published version. A download that a phone refuses has two tries for each version (`db/damaged-downloads.ts`), however often the app starts; Settings then says why it is not downloaded again. "Try again" there allows more. On the website with the recordings in packs an old file with all of them is not fetched anew; it can be deleted in Settings.

On a phone the app does not stop a download when it leaves the foreground. iOS goes on with it by itself, Android for as long as it lets the app run. If the app or the connection ends, the file starts from zero. iOS waits for a lost connection without a word, so after 15 seconds in which nothing arrived the gate says so (`DownloadProgress`). What the system says of a download that broke off is in its own words, and only in the log: the user reads that of `BrokenOffError`. A file for which there is no room is not begun (`NoRoomError`). The user is told once (`isNewlyFull()`), and it is downloaded on the first return with room for it.

A file on a phone that is marked as installed but is missing or empty counts as not installed. Without the full dictionary the mini one is opened, after the migrations that it missed meanwhile. Without both, the gate downloads the mini one.

Audio, strokes and extended data are each opened once and stay open until the file is replaced or the databases move to another window (`ensureOptionalDb()` in `db/provider.tsx`). On web every open copies the whole file into SQLite's memory, which ends at 2 GB. When every return to the tab opened audio and strokes again, the seventh filled it. Our patch to expo-sqlite makes an open that finds no room there fail. Without it, the file was written over all open databases, `user.db` included, and none worked until a reload.

After an update of the dictionary, as at a start, the installed audio, strokes and extended files are opened first (`initInstalledOptionalData()`), whether or not newer ones can be downloaded.

A download that arrived whole and could not be stored in the browser is not tried again in that tab if there is no room or no memory for it (`db/not-stored.ts`). For any other reason, such as Safari cutting a page in the background off from its storage, there is a second try on the next return. Once no more tries follow, the user is told at the end of the first run that ends with the page in view. The note is in `sessionStorage`, as a browser short of memory drops a page in the background and loads it again on the return.

**No file fails without a word.** Each has its state in `backgroundStatus`, and who needs it says so: the search, the names and the counters, the course. Of the recordings and the strokes no page says anything, so Settings does, also while they wait for Wi-Fi (`MissingFilesNote`). If a run itself breaks off, as when a look at what is there fails, whatever was still on its way counts as failed, and the next return to the app tries again. So does all that is missing if the list of the files does not come.

**A damaged dictionary never leads to the recovery screen of `user.db`,** which offers to delete what the user made. Their errors cannot be told apart by their words: on web both databases, and the server of the cloud too, give those of SQLite. So each open file notes the errors that it gives (`knowErrorsOf()`, `db/dictionary-errors.ts`), and the handles of `user.db` theirs (`noteUserDbError()`), and `GlobalErrorHandler` goes by that alone. An error of neither gets the plain error screen. The first query of the dictionary that SQLite calls damaged brings up a page that offers to load it again, also where the page that asked catches the error, and on a phone, which hears of no unhandled rejection once the app is released. "Not now" goes on without that page until the next start. A later error that matters less does not cover it, nor the recovery screen, which covers it in turn.

"Reset Dictionary" and that page (`resetDictionary()`) first ask for the list of the files, as without a connection there would be no dictionary at all. `deleteDownloadedData()` forgets the versions first and then deletes the files, also those that are open, which `deleteDatabaseAsync()` refuses. Their space is free once they are closed: on iOS as the app restarts, on Android only as its process ends, since expo-sqlite does not close them there.

On native, background downloads are WiFi-gated. The full dictionary and the course can be had at once with "Download now" (`fullDownload` and `courseDownload` of the provider): the file comes alone, and the others go on waiting. That holds until it is there or the app is closed, so a try that failed goes on. "Try again" starts the full dictionary beside a file that is on its way (`takeFullNow`). On web, the visibility handler retries incomplete background downloads when the tab regains focus. The `bgInitStarted` ref prevents concurrent executions and resets in `.finally()` to allow re-triggering.

### Sync UI (`components/BackgroundDownloadBanner.tsx`)

A slim progress bar + label:

- **Syncing**: blue progress bar with phase labels ("Syncing — Uploading lists...")
- **Background download**: progress bar with download label and percentage
- **Sync error**: red bar, dismissed after 15 seconds or when the next sync starts
- **Silent sync**: progress bar hidden entirely (timer-based syncs)

It covers nothing. Progress has one line in a strip that is free anyway: that of an iPhone's home bar, or the one between the tabs and the title on the web. There it grows no further than the strip, and is shortened at its end. Where there is no such strip, as on an iPhone with a home button and on Android, it has a row above the tabs on the first page of each tab, and further in only the bar, as a book or a study session keeps its room. A message, which is a failed sync or a wait for the last account, can be long, so it always has a row, as high as its text, above the tabs on phones and at the bottom on the web. So the banner is mounted twice, for the strip in `app/_layout.tsx` and for the row in `app/(tabs)/_layout.tsx`, and each shows only what is for its place.

**A library that does not open** is told by `components/LateLibraryNotice.tsx`, as every page then waits without a word. It comes after 30 seconds without a database (`isLibraryLate` of the sync provider), whatever holds it up: the opening itself, work of the last account, or the check whose data it is. It does not come while the account's question is open, nor once the user went on without the library. An upgrade of a database with two years of data, with every index and both repairs still to be made, took 18 seconds on a busy disk and under one in memory. "Try again" starts the app anew (`restartApp()`), since another try beside the first would wait for the same thing, and the library still opens by itself if it can. While work of the last account is being saved the notice says so, and that what is not saved yet is lost then. It never offers a reset.

**A sign-in that has expired** is told by `components/SignedOutNotice.tsx`, for data that had an owner (`hasHadOwner()`), once Clerk's server has said so (`useIsSignedOut()`, as a phone without a connection takes nobody for signed in either): that lists and progress are kept on the device, with the way to the sign-in. It stays until it is closed, so it has a row of its own, above the tab bar on phones and at the bottom on the web, and is only on the first page of each tab. A book or a study session keeps its room. Once closed it does not come back while the app runs, or in the same browser tab, unless another sign-in expires.

**What needs an account says so, with the way to one.** On the page of a word, `components/SignInButton.tsx` stands in the place of "Generate" once Clerk's server has said that nobody is signed in (`useIsSignedOut()`), and in a book it answers "Explain". It opens the sign-in over the page, which leads back to the same word or book. Anybody else reads the real reason of an error: no connection, or a limit that is used up. `test/first-day.test.tsx` covers both.

Progress animates smoothly — moves 1% per 30ms tick toward the target, with snap-ahead logic if the target jumps more than 30%.

### Sync data reactivity

After sync pulls remote data, the UI needs to reflect the changes. Three patterns are used, each for different situations:

#### 1. Zustand store reload (`reloadStores()`)

**When to use:** For data shown on multiple screens simultaneously (bookmarks, list index).

After any successful pull, `sync-provider.tsx` awaits `reloadStores(userDb)` which reloads all registered Zustand stores in parallel via `Promise.all`. Components subscribed to those stores re-render automatically. `reloadStores` is also awaited after reconciliation, first-sync choice, and hard sync.

Current stores with `.load()`:

- `useBookmarkStore` — bookmark icons across all screens
- `useListsStore` — list index (names, entry counts, SRS progress)

Both load through `readBetweenChanges()`, which reads again if a list changed meanwhile. Whatever changes a list on screen calls `noteListChange()` for that, as `addList()`, `removeList()` and `updateList()` do.

**To add a new store:** Add a `.load(userDb)` method to the store, then add the call to `reloadStores()` in `sync-provider.tsx`.

#### 2. `lastSyncAt` dependency (`useSync().lastSyncAt`)

**When to use:** For screens that load data into local `useState` via `useEffect`. Adding `lastSyncAt` to the effect's dependency array triggers a reload when sync completes.

```ts
const { lastSyncAt } = useSync();
useEffect(() => {
  loadData();
}, [userDb, lastSyncAt]);
```

Screens using this pattern:

- `lists/[id].tsx` — list detail (entries + SRS counts)
- `lists/stats.tsx` — review statistics
- `lists/marked-for-review.tsx` — marked entries
- `reader/index.tsx` — book library
- `DueCardsSection.tsx` — SRS due card counts

#### 3. Load-on-open (no sync watcher needed)

**When to use:** For screens/components that always load fresh data when opened.

- `BookmarkPopover` — reloads every time the popover opens
- `lists/study.tsx` — loads cards fresh per study session
- Game screens — load word sets fresh per game session

#### When to use which

| Scenario                                               | Pattern                      |
| ------------------------------------------------------ | ---------------------------- |
| Data shown across many screens (bookmarks, list names) | Zustand store with `.load()` |
| Screen with local `useState` + `useEffect`             | Add `lastSyncAt` to deps     |
| Modal/popover that loads fresh on every open           | No sync watcher needed       |
| Session screen (study, games) that loads once          | No sync watcher needed       |

### Hard Sync (`components/HardSyncModal.tsx`)

Available in Settings > Data when signed in. `resetLocalUserData()` wipes the local copy of what the cloud has, the in-memory stores are reloaded, and a sync then fetches everything. "Use Cloud Data" after a refresh does the same. Both go through `replaceWithCloud()` in the sync provider.

- **Nothing is cleared before the cloud has answered.** `requireCloud()` connects and sends a query that needs nothing but a token the server takes. If that fails, or takes more than 10 seconds, the user is told why and the device stays as it is. It is asked at once, as a sync gives each request two minutes, and again in `withoutSync()` right before the clearing, as the sending and the question can take long. After that `moveCardsInCloud()` runs, under the same limit and rule: if it fails, nothing is cleared. If a slow connection needs longer for that (at 20 KB/s more than about 1500 cards to move, at 1 MB/s 78,000), the next sync does it, where each request has its two minutes. A request that is still on its way then does no harm. The first sign-in's "Use Cloud Data" asks first too.
- **Only this account's data.** Until the device's data is settled as this account's (see [Account change detection](#account-change-detection)), nothing is cleared and the user is told so.
- **Hard Sync sends what is unsent first.** It is there to mend a device, not to undo the user's work, and the loop would have sent those changes within 30 seconds anyway. That sync always compares (`beforeClearing`), though nothing says that it is due: what it does not find is deleted next, and can be the only copy, as after [a clock that was set back](#comparing). With 50,000 cards that is one more request and takes under a second, against 46 MB for the download that follows. Its answer grows with the number of days that have rows: 41 KB for a few, 159 KB for 700. It also sends every practice session, whatever its date: 0.6 MB for 1,000 of them. The server ignores those that it has. One that a slow clock dated before the last clearing of the history is sent too, but stays hidden there, so it is gone from this device without a question. So a history that was cleared on a build before `sessions_cleared_until` comes back if a device that still has it does a hard sync. Clearing it again clears it everywhere. A sync that fails though the cloud answers does not stop it, or it could not mend what makes the sync fail. If that sync failed, as when the server is full or the compare is cut off, or the server refused a row, nothing is cleared before the user is asked, and told that such changes will be lost. The question holds nothing up. Books under Recent that were never saved are not sent, and the dialog says that they go.
- **"Use Cloud Data" does not send them**: to drop them is what the user chose, over "Merge", and the dialog says so.
- **What is changed after the user agreed is not lost.** They agreed to lose what there was, so nothing is cleared then, and they are told to try again. The same goes for what is changed while Hard Sync sends the rest, unless they are asked after that. The transaction that clears the rows looks at their dates first (`hasChangedSince()`): `markDirty()` comes after the write, which would be too late. A clock that was ahead can have dated rows later than that. So what this device has with a date in the future is noted as the user is asked (`thisMoment()`), and such a row counts as changed if its date is another one by then: an edit [moves it on](#conflict-resolution). What is changed after the clock was set back during all this is not noticed, as its date is earlier, and is lost. A confused pair that two devices sent is settled again by each compare until the server takes the result, so it keeps its date if that changes nothing (`settlePair()`). A row that this sync pulled counts too if another device changed it after the user asked, or dated it in the future. Trying again helps. Nor is anything cleared once they cancel, or the account leaves, and no dialog speaks of it.

- **All or nothing.** The rows go in one transaction with the sync cursors (`sync_meta`, but for the owner, the note that nothing of an earlier build is unsent, a clearing of the practice history that was not sent yet, and `sent_until`, see below). Cursors that outlive the rows would keep the next sync from fetching them, so an app closed halfway would have lost them.
- **Never during a sync.** Both run in `withoutSync()`. A sync still running would write its cursors after the wipe. What the app saves during the wipe waits for its end (`userDb.alone()`), or it would be wiped too, or undone with a wipe that failed.
- **History the cloud has no copy of stays:** `review_logs`, `practice_events`, `confusion_events`, `game_scores` and the device-only tables. Foreign keys are off for the wipe, or deleting the cards would delete their reviews. Until the cards are back, and for good if the cloud never had them, those reviews belong to no card: queries join `srs_cards`, and a restore leaves out those whose card is not there yet. The first sign-in's "Use Cloud Data" clears the history and the device-only tables too (`wipeAccountData()`), as nobody knows whose they are.
- **Default lists** stay, with their words in the order that the user's place goes by, but for one marked deleted. What the cloud has newer of their settings and the place comes with the next sync. The seeding flags in `app_flags` are cleared. So the next page that [needs them](#built-in-lists) adds what is missing, at the end, which mends a damaged one.
- **The interval repair** (`db/simple-repair.ts`) stays done: its flag is kept, and so are the cards it lifted that nobody has reviewed since. The cloud has those as they were before. A newer review from there still replaces them. A lifted card with a change that was never sent goes, or it could outlive its list: the wipe notes in `sent_until` when the last push was, and keeps only cards from before. A restore clears that note.
- **Then the download.** If the sync that follows fails, the user is told, and it is tried again at the next tick.

### Data deletion (`components/DeleteDataModal.tsx`)

Users can selectively delete data by category from Settings:

| Category   | Mutable tables                      | Append tables                      |
| ---------- | ----------------------------------- | ---------------------------------- |
| Lists      | lists, list_entries, built_in_lists | —                                  |
| Flashcards | srs_cards                           | review_logs                        |
| Books      | books, furigana_pins                | —                                  |
| Notes      | user_kanji_notes                    | —                                  |
| Marks      | —                                   | —                                  |
| Practice   | —                                   | practice_events, practice_sessions |
| Games      | —                                   | game_scores                        |
| Confusion  | confusion_pairs                     | confusion_events                   |

Mutable tables are soft-deleted (syncs to remote). Append tables are hard-deleted here, and what early builds sent of them also on the server. `practice_sessions` is on the server and on other devices too: the next sync deletes them there by date, and the others hear of it as described under [Cleared practice history](#cleared-practice-history). A sync runs after deletion to propagate changes.

Tables that never leave the device are listed as `local` and cleared here only: `review_marks` under Marks, and `primitive_note_assoc`, which is made from the notes, under Notes. `db/sync-helpers.test.ts` fails when a table is in no category.

Everything chosen is deleted here in one transaction. It and a change of account run with foreign keys off, as SQLite otherwise deletes one row after the other to look for rows that depend on it: over ten seconds for 400,000 reviews. So nothing goes along with its parent, and each table has to be named. The same test fills every table there is and fails if a change of account leaves a row in one.

A row that is marked deleted keeps its content, in the cloud too, except for [the text of a book](#sync-engine-dbsync-enginets), as [restoring a backup](#backup-and-restore-libdata-backupts) brings it back from there. Only deleting the account removes it, see [Account change detection](#account-change-detection).

### Key files

| File                                      | Purpose                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| `lib/auth.tsx`                            | Clerk auth provider, local mode fallback, `useAuth()` hook                  |
| `db/turso-client.ts`                      | Turso client factory, `isSyncEnabled()`                                     |
| `db/sync-engine.ts`                       | Core push/pull logic, LWW resolution, schema migrations, `isNetworkError()` |
| `db/sync-provider.tsx`                    | Sync orchestration, triggers, queue, dirty flag, offline detection          |
| `db/sync-helpers.ts`                      | `softDelete()`, `resetLocalUserData()`, push filters, data categories       |
| `server/lib/user-database.ts`             | Names, makes and deletes each user's database, and gives access to it       |
| `components/BackgroundDownloadBanner.tsx` | Sync/download progress UI                                                   |
| `components/SignedOutNotice.tsx`          | Notice of an expired sign-in                                                |
| `components/DeleteDataModal.tsx`          | Selective data deletion with category toggles                               |
| `components/DeleteAccountModal.tsx`       | Deletes the account with everything in the cloud and on the device          |
| `components/HardSyncModal.tsx`            | Full wipe + re-pull from cloud                                              |
| `app/sign-in.tsx`                         | Email + password sign-in with MFA support                                   |
| `app/sign-up.tsx`                         | Email + password sign-up with email verification                            |

## AI API

Five routes call OpenAI. They live in `server/routes/`, are mounted on the single Hono app
(`server/app.ts`), and share one middleware chain:

```
authMiddleware → entitlement(feature) → maxBodyBytes(limit) → jsonBody(schema) → rateLimit(endpoint)
```

| Endpoint                       | Route file          | Quota cost | Returns                                                                               |
| ------------------------------ | ------------------- | ---------- | ------------------------------------------------------------------------------------- |
| `/api/reader/explain-sentence` | `readerExplain.ts`  | 2          | Grammar/meaning breakdown of a selected sentence                                      |
| `/api/words/example-sentences` | `wordsExample.ts`   | 1          | Three example sentences for a dictionary headword                                     |
| `/api/kanji/mnemonic`          | `kanjiMnemonic.ts`  | 1          | A mnemonic built from a kanji's primitives                                            |
| `/api/words/context-sentences` | `wordsContext.ts`   | 2          | Sentences for **up to 5 words**, for Read in Context                                  |
| `/api/words/fill-blank`        | `wordsFillBlank.ts` | 2          | Cloze questions for **up to 4 words**, each with a candidate pool for its distractors |

Nothing goes to an AI route before the user allows it. `requestAi()` (`lib/ai-request.ts`) is the
only way there and first calls `requireAiConsent()` (`lib/ai-consent.ts`), which `AiConsent`
(`components/AiConsent.tsx`, in the root layout) answers with a dialog. "Allow" is kept in the
settings on the device per account (`aiAllowedUserIds`), can be taken back in Settings and goes with the account. "Not now"
is kept nowhere: the request ends in an `AiNotAllowedError`, which is never retried, and the next
use asks again. Of a game only Start asks. The batches after it come by themselves and stop if AI
was switched off meanwhile. The dialog names everything that is sent, so it changes with the
requests. The server sends OpenAI no user id. Under an answer goes a `ReportAiAnswer`, which opens a
mail to support with the answer in it. A kanji story has it while it is in the editor as it came.
Once it is saved it is the learner's own note, and nothing tells it from one they wrote.

Request schemas live in `lib/api-contract.ts` — shared by the routes and, through
`hc<AppType>`, by the typed RPC client (`lib/api-client.ts`). The zod helpers **truncate**
rather than reject (`reqTrimmed`, `optTrimmed`, `trimmedArray`), so an over-long field
shortens instead of failing the request.

### Quotas and entitlements

Three counters guard AI spend, all in `api/_shared/rate-limit.ts`, all stored in a small
shared Turso database (`TURSO_QUOTA_DB_URL` + `TURSO_QUOTA_DB_TOKEN`), and asked in this order:

| Counter      | Table             | Limit                                                | Scope            |
| ------------ | ----------------- | ---------------------------------------------------- | ---------------- |
| Short window | `request_counts`  | 40 units a minute                                    | one Clerk user   |
| Per user     | `ai_user_usage`   | `AI_DAILY_QUOTA`, default 100/day (capped at 10 000) | one Clerk user   |
| Service-wide | `ai_global_usage` | `AI_GLOBAL_DAILY_QUOTA`, default 2000/day            | everyone, summed |

A user's day is enough for 50 explained sentences, or 200 to 250 words in the games. An account has 30 units on
each of its first three days, counted in UTC (`server/lib/account-age.ts`), and the app says so when they are used up.
Clerk is asked for the day of the sign-up once for an account and a process. Without an answer the 30 units hold, without a word of a new account, and it is asked again a minute later at the earliest.
An account that is deleted and made again is a new one, with its own counters.

All five endpoints share one weighted `ai` bucket. Cost is **per request**, charged _before_
the OpenAI call — so a request whose response turns out to be unusable still costs its units.
One that OpenAI does not take, or not from this server (429, 503, a refused key, region or model), is
given back to both daily counters (`giveBackDailyQuota()`), but not to the short window. Any other
error status keeps the charge, as the request itself can be the cause. One that the service-wide limit refuses is given back to the
user, or whoever keeps trying would be told that they have used up their own day.
The service-wide counter exists because per-user limits bound nothing in aggregate: N
accounts cost N x their limit.

All counters use the same **single conditional statement** (`add()`), which increments and
tests the limit, with `RETURNING` handing back the new total in the same round trip:

```sql
INSERT INTO ai_user_usage (user_id, day, count) VALUES (:user_id, :day, :cost)
ON CONFLICT(user_id, day) DO UPDATE SET count = count + :cost
WHERE count + :cost <= :limit
RETURNING count
```

No rows returned means the day is full. This matters: a read-then-write lets two concurrent
requests read the same total and both pass — exactly what an abusive client would ride. The
per-user counter used to live in Clerk `privateMetadata`, which cost two Clerk API calls per
request and was raceable for that reason.

Rows are keyed by UTC day, so counters reset without a job; stale rows are pruned once per
process. Two deliberate behaviours:

- **Fails closed.** If the counter database can't be reached, AI routes return 503 rather
  than running uncapped — every AI feature depends on it being up. The app says that the AI is
  not available (`ai_unavailable`).
- **Needs the counter database.** With the env vars unset the AI routes return 503. Only the
  local dev server answers without counting (`allowUncountedAi()` in `server/dev.ts`), so
  self-hosters need a libSQL database for the counters too.

The caller's own limits come first, so a request they already refuse never spends from the
shared budget.

### Limits on other requests

`countRequest()` counts these in `request_counts` too, in windows that begin at fixed times:

| Route              | Limit in 10 minutes                    | Why this many                                                                                                 |
| ------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `/api/turso-token` | 60 for a user                          | A device asks once a day, every 5 minutes and at a return without a database, every 30 seconds after an error |
| `/proxy/*`         | 300 for an IPv4 address or an IPv6 /64 | A book or a chapter is one request, a search one for each pause in typing, and a list of 1000 chapters ten    |

- **The proxy** is only used by the website. What Vercel answers from its own copy never gets
  to the function, so it is not counted. No address is stored, only a keyed hash that changes
  each day. Rows of windows that are over are removed when a server process starts.
- **Syncs and books do not depend on the counters**, nor wait for them for more than a second
  or two. Requests are still limited then.
- **Every refusal is a 429** with `Retry-After`, and the app says when to try again. The day's AI
  limits are put into words by `lib/api-error.ts`, the one for a minute by the server. `download()`
  goes by `Retry-After` (`lib/try-again.ts`), as a site can refuse as well. A sync names no exact
  time (`lib/turso-token.ts`): it is tried again by itself, and a new time would be a new banner.
- **Why not Vercel's firewall.** Its rate limits cannot be set in `vercel.json`, which only knows
  [`deny` and `challenge`](https://vercel.com/docs/vercel-firewall/vercel-waf/custom-rules#configuration-in-verceljson),
  and are [billed by use](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting#pricing).

`entitlement(feature)` (`api/_shared/entitlements.ts`) is a real seam that currently allows
everything; billing hooks in there without touching clients.

### Context sentences (`server/routes/wordsContext.ts`)

Read in Context shows a sentence with one word in red and grades the kana the player types.
That only works if the response satisfies invariants the model can't be trusted to hold, so
`lib/context-sentences.ts` filters every sentence — on the server, and again on the client
before it reaches the renderer:

- `targetSurface` occurs in `sentence` **exactly once** — the red span is found with
  `indexOf`, so a second occurrence would be ambiguous.
- `targetSurface` is not all kana — kanji, letters and digits (Ｔシャツ, ２０) have to be read.
- `targetReading` is kana only — it is compared against what the player types. The dots of
  シー・エム are taken out first.
- The surface belongs to the **requested** headword (`matchesHeadword`): it shares a kanji
  with it and, when the headword starts with kanji, opens with that same kanji (allowing a
  leading お/ご/御). A headword of letters or digits has to be there as it is, in either width.
  Without this, a sentence targeting an unrelated word passes every other check.

The answer names a word only by its spelling, so entries spelled the same (方, かた and ほう) are
never in one batch (`keyOf` of the pump). `surfaceReadings()` then checks the reading against the
entry, drops a sentence written for the other word, and gives every reading of the entry in the
form of the sentence: 明日 may be typed as あした or あす. A sound that changes in a count (びき, ろっ),
なん for 何 and いい for 良い are taken, though the entry does not list them.

Sentences that fail are dropped, not repaired. A word that loses all of its sentences simply
doesn't come back; only an entirely empty result is an error.

### Fill-blank questions (`server/routes/wordsFillBlank.ts`)

Fill in the Blank shows a sentence with one word cut out and four choices, **all drawn from
the player's own list**. Two decisions carry the design:

- **The model returns the sentence with the answer still in it**, plus `answerSurface`. The
  client cuts the blank by `indexOf`, which `toPlayableQuestion` guarantees matches exactly
  once. Asking the model to place a placeholder token is the obvious alternative and is far
  more fragile.
- **The client picks the candidate pool, the model picks from it.** Sending a whole list is
  impossible and letting the model invent words breaks the "from your own list" promise, so
  `lib/fill-blank-candidates.ts` ranks the round's other words by part of speech, JLPT level,
  shared kanji and length, and offers the ten best. `toPlayableOption` then rejects any
  distractor whose `word` isn't in that pool.

Every field of a distractor is validated, not just its word: `surface` is free model text
rendered into a tappable button, so `surfaceBelongsToHeadword` anchors it to the word it
claims to be a form of. Kana-only headwords need their own rule there — `matchesHeadword`
has no kanji to anchor on, and a first-mora check would reject irregulars (来る → きます).

A round needs **four distinct headwords** (`MIN_FILL_BLANK_WORDS`); below that no word has
three others to stand beside it. Entries sharing a headword collapse, so the check counts
headwords, not entries. A choice that sounds like the answer, is part of it or is its
polite form (母 and お母さん) could be right as well and is never offered. `toAskableEntries()`
leaves out a word with fewer than three other choices before a request is paid for it; it can
still be a choice for the others.

### No cache, by design

Nothing about generated sentences is persisted — no table, no sync, no reuse across
sessions. Consequences worth knowing before changing it:

- Both AI games require a connection and a signed-in account. There is no offline path.
- Read in Context asks for `sentencesPerWord: 1` — an extra sentence would be paid for and
  thrown away.
- Failure classes are distinguished so quota is never spent twice on a settled answer.
  `AiQuotaError` and `AiUnusableResponseError` (a 200 whose sentences were all unplayable),
  in `lib/ai-errors.ts`, are never retried; a transient failure is retried once.
- OpenAI answers 429 both for a short overload and for an account that is out of credit or at a
  spending limit. `api/_shared/openai.ts` tells them apart by the error's code. The first asks the
  user to try again; the second is a 503 with the code `ai_unavailable`, an `AiUnavailableError`
  in the app, which says that the AI is used up for now and everything else works. A key or a model
  that OpenAI does not know has the same code, but says "not available". It is not retried and ends
  a game's prefetch. What OpenAI refused is not charged for.
- Every AI request of the app goes through `requestAi()` (`lib/ai-request.ts`). It gives up
  after 70s, the sign-in and the reading of the answer included but not the question whether AI may
  be used, and what it throws is a sentence for the user. The sign-in alone gets 15s, as offline
  Clerk goes on trying for minutes, and a game does not wait for it twice. Clerk may also say at once
  that there is no token, so a missing one names the connection as well as the sign-in.

### Prefetch pump (`hooks/useBatchPrefetch.ts`)

Generic over item and round type, so every AI game shares one copy of this logic.
`hooks/useContextSentences.ts` and `hooks/useFillBlankQuestions.ts` are thin wrappers, each
supplying a `fetchBatch`; a wrapper's `fetchBatch` must return `[]` rather than call through
when its batch yields nothing askable, since the request helpers throw on an empty word list
and that is not a settled failure the pump would stop retrying.

Batches (5 words for Read in Context, 4 for Fill in the Blank) are fetched **sequentially**
(parallel batches would race the quota counter above), keeping 10 and 8 rounds respectively
ahead of the player. The first batch is awaited before
play starts; the rest arrive during play. A failed first batch keeps the player on the
select screen with the error; later on, two consecutive failed batches stop generation and
the round ends early with the reason shown on the done screen.

Model selection falls back through a chain, most specific first:
`OPENAI_FILL_BLANK_MODEL` (fill-blank only) → `OPENAI_CONTEXT_SENTENCES_MODEL` →
`OPENAI_WORD_EXAMPLES_MODEL` → `OPENAI_EXPLAIN_MODEL`. The OpenAI call is capped at 35s,
under the 60s Vercel function ceiling set by `vercel.json`.

### Shared typing core (`lib/typing-core.ts`)

`evaluateTypingInput()` grades one keystroke of kana typing — IME conversion, per-character
status, flick-keyboard intermediates, completion, and over-length. It takes a plain string
target, so it drives the typing game and study screen (target = a `DictEntry` reading) and
Read in Context (target = a conjugated surface reading inside a sentence) from one
implementation.

- **Several readings.** Input is wrong only once it is no longer the beginning of any accepted
  reading, and as long as the one it followed furthest (`reading`), so a slip can still be taken
  back. The screens color and show that one, not always the first.
- **A whole reading that could still go on** (アダプタ of アダプター) is `waiting`:
  `useAnswerPause()` takes it when nothing follows for `ANSWER_PAUSE_MS`, and Enter takes it at
  once. If kana follow that lead to no longer reading, the word is right and the typing game gives
  the rest (`answer.rest`) to the next word. A syllable or flick under way decides nothing yet.
- **A twin is neither right nor wrong.** A typed flashcard that asks with the meaning fits every word
  of the list with the same whole meaning: だれ for どなた. `readTwinReadings()` looks those up once a
  session, and `twin` says what the input is of one. Its letters are not wrong, and the whole of it
  empties the field with a line that says so. Nothing is stored. チョコ on the way to チョコレート
  could be either, so only Enter tells. An Enter right after the line takes it away, and is no hint.
- **The typing game has twins too: words with the same spelling.** It shows 人気 and no meaning, so にんき is
  no mistake where ひとけ is asked. `readOtherReadings()` (`db/same-spelling.ts`) reads them with each page:
  those of the list, and of the rest of the dictionary the common ones, or さん would do for 山. Who types
  right on, as after an answer that was taken, is told as well, and the letters after that are dropped
  until half a second passes without one, as they were meant for the next word. Backspace goes to the word
  before only once the line is gone. Read in Context has none: there the sentence decides.
- **A word said aloud** counts in kana and in any of its spellings (`lib/heard-word.ts`), however a long
  vowel or a number is written. Speech recognition picks the spelling, which may be that of another word: 橋
  for a 箸 that was said rightly. So if none fits, the transcript is looked up (`db/same-sound.ts`), without
  its punctuation and with its numbers in kanji, but without deinflection. It counts if it is a word with a
  common reading that the card's word has too. Of the 22,575 words with a JLPT level 4,653 have such a
  homophone.
  - It cannot hear the pitch accent, so 橋 said for 箸 is let through.
  - 665 words have a homophone that is commonly read in another way as well: 市場 counts for 至上
    (しじょう), though いちば may have been said. By rare readings too it would be 1,660, as 生 for 木 (き).
- **Romaji is read as an input method reads it.** A last single `n` is ん after that pause, with
  Enter, or before a consonant other than n and y; `nn` is ん at once. The romaji on a word page
  is not always accepted: `sannin` is さんいん (山陰), not さんにん (三人), and `paasento` is
  ぱあせんと. The games show kana, never romaji, and taking such spellings would let one word pass
  for another.

## Dev Server

For web development, run the dev server alongside Expo:

```bash
yarn serve:dev   # Start dev server on localhost:3001
yarn web         # Start Expo web dev server (separate terminal)
```

The dev server (`server/dev.ts`) runs the **same Hono app** as production (see `server/`) on port 3001, mirroring the prod topology (one origin for API + proxy + data). It provides three services:

1. **API** (`/api/*`) — the real backend routes (`server/routes/*`), run locally through the Hono app. Web dev talks to this automatically: `lib/env.ts` points `API_BASE_URL` at `http://localhost:3001` when `Platform.OS === "web"` and `__DEV__`, so the web app never hits the deployed API. **Requires `yarn serve:dev` to be running**, plus `CLERK_SECRET_KEY` and `OPENAI_API_KEY` in your `.env` for the AI routes. The Turso routes (`/api/turso-token`, `/api/provision-db`) are **forwarded to the deployed API** (`DEV_PROD_API_BASE`, default `https://jiten.tokyo`), so no Turso secrets are needed locally — Turso sync itself never goes through this server (the libsql client talks to Turso directly).

   **To sync during development** (`EXPO_PUBLIC_DEV_SYNC=1`), `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` here and `CLERK_SECRET_KEY` on the deployment that answers have to be of the same Clerk instance, or it answers 401. The keys of a production instance only work on its own domain, so on `localhost` that is a development instance. Point `DEV_PROD_API_BASE` to a deployment that has its secret key, with `TURSO_API_TOKEN`, `TURSO_ORG` and `TURSO_GROUP`. Everything else works without it: leave `EXPO_PUBLIC_DEV_SYNC` empty. The AI routes run locally, and need the secret key of that same instance in your `.env`.

2. **Dictionary file server** — serves files directly from `assets/` (`dictionary.db`, `dictionary-extended.db`, `dict-manifest.json`, etc.) with CORS headers and Range support. The `.env` file points `EXPO_PUBLIC_DICT_MANIFEST_URL` to `http://localhost:3001/dict-manifest.json`. **Important**: since the dev server serves `assets/` live, corrupting or deleting any DB file there immediately breaks your local dev environment and simulator.

3. **External-API proxy** (`/proxy/*`) — proxies external APIs to avoid CORS issues on web. In production one rewrite in `vercel.json` sends all of `/proxy/*` to the same app:

| Dev URL                              | Proxied to                    |
| ------------------------------------ | ----------------------------- |
| `localhost:3001/proxy/aozora/*`      | `https://www.aozora.gr.jp/*`  |
| `localhost:3001/proxy/syosetu-api/*` | `https://api.syosetu.com/*`   |
| `localhost:3001/proxy/syosetu/*`     | `https://ncode.syosetu.com/*` |

Each site has a rule for the addresses that the app asks for (`SITES` in `server/routes/proxy.ts`): the list of all books and their pages, the search with its own parameters, and, in development alone, novels and chapters. Any other is asked of nobody and gets a 404, or a 403 for a novel in production, and a redirect is followed only to an address that has such a rule. An address that the app begins to use needs a rule there.

In dev mode (`__DEV__`), `lib/proxy.ts` automatically routes proxy URLs to `localhost:3001`. In production, it uses relative paths handled by the Vercel rewrite; `server/routes/proxy.test.ts` puts every address the app builds through it.

Syosetu answers the production server with a 403 for every page of a novel, whatever headers it sends, so there novels open only in the native app. In development they open, as the proxy runs on your own computer. The search works. The website says so (`NOVELS_REFUSED` in `lib/syosetu-api.ts`).

The API is deployed to Vercel as a single catch-all function (`api/[...route].ts` → `getRequestListener(app.fetch)` on the Node runtime; a `vercel.json` rewrite routes nested `/api/*` paths to it). Native (iOS/Android) doesn't use the local proxy — it calls external APIs directly — and uses the configured `EXPO_PUBLIC_API_BASE_URL` for the backend.

### Deployments of the website

Vercel deploys `master` alone (`git.deploymentEnabled` in `vercel.json`), so a pull request has no preview. To get one on purpose, run `vercel pull`, `vercel build` and `vercel deploy --prebuilt` in a checkout of the branch: that builds on your own computer and nothing at Vercel.

Of `master` it builds only what is in the website: `scripts/skip-website-build.sh` skips a commit if nothing but docs, tests, `*.md` and `.github/` changed since the last deployment. A change in `public/`, `api/`, `server/` or `packages/` always builds. If a variable was changed at Vercel and not the code, deploy again with "Use project's Ignore Build Step" unchecked, or the build is skipped.

## SRS and Day Boundary

### Day reset hour

The app uses a configurable "day reset hour" (default 3am, range 0–6) to define logical day boundaries. This affects:

- **SRS due cutoff** — both Simple SRS and FSRS show all cards due before the next reset hour as "due today". A card due at 11pm tonight shows as due even if you study at 9am. This matches expected's behavior of showing all cards due within the current day, so time-of-day doesn't affect which cards appear.
- **Stats and streaks** — the streak, the calendar, the week, the review of a day and the Today card go by the logical day of each answer, which it [keeps](#the-day-of-an-answer).
- **Review marks** — marks are deduplicated per word, list and logical day: a word flagged in two lists has a flag in each, and taking one off leaves the other. The study screen remembers since when each word is flagged, so that taking a flag off also removes the mark of an evening before.

What is due, new, flagged or recent goes by the device's clock of now, in SQL as well (`'localtime'`), so traveling across timezones shifts the boundary. A day is a `YYYY-MM-DD` label: get today's from `getLogicalToday()` and others with `shiftDay()`, never from `toISOString()`, which gives the UTC day.

A page that shows what is due or done today can stay open overnight. `useRecount()` (`hooks/useRecount.ts`) gives it another number when the app comes back to the front and when a study day begins: count again for each one, and leave the old numbers on the screen meanwhile.

Setting: `stores/settings.ts` → `dayResetHourAtom`. UI: Settings → "Day Reset Time".

### The day of an answer

A study day is the date on the learner's clock, which begins at the reset hour instead of midnight. An answer belongs to the one it was given on, for good: another time zone or another reset hour later does not move it.

- **What is stored:** `day_shift` in `practice_events` and `confusion_events`, the minutes that the zone was ahead of Greenwich, less the reset hour (`getDayShift()`). Tokyo with a day from 3 has 540 - 180 = 360. The time plus these minutes gives the date. `sqlAnswerDay()` is the one place that reads it, for the calendar, the week, the review of a day with its mix-ups and the Today card, and the streak groups by it
- **The streak** (`lib/streak.ts`) goes on with an answer if its date follows the newest one so far, or if no day lies between it and the answer before by the clock of either. So it does not end where the calendar has no hole, unless a missed date was filled in later, after a flight west. A flight east leaves out a date, and by the clock of before none is missed. After one west the next date can begin over a day later, and in the calendar none is missed. It counts the different dates that the clocks showed, so it has as many days as the calendar has, however often the learner moves. Just after a flight those can be two within a few hours
- **Days after today are left out.** A clock that was ahead can have dated an answer there. It counts once its date has come, though nobody may study then
- **Answers from before 30 December 2026 have no clock**, nor do those from the file of an older build or given in one. Everywhere but in the streak they go by the device's clock of now, as all did before. For the streak all of them are taken by that clock, or by one that a later answer has, whichever makes it longest

What this leaves:

- **A trip before the first answer after the update** shortens the streak as before, until the learner is home
- **For 90 days after the update** the calendar can move answers from before it while the learner is away, as it goes back that far
- **After a flight west** the answers of today can have tomorrow's date. The streak counts them at once, the calendar and the Today card show them on that date
- **Old answers can get more days than at home** by a clock that the learner had only later, that of winter included. Who studied in the morning and in the evening of every other day may have done so on every day of another zone. A day missed just before the first answer with a clock can disappear too, on a later trip east
- **Around the night in which clocks go forward**, a day missed does not end the streak if the answer before it was given in the last hour of a study day, or the one after it in the first. By the clock of the other side that answer is on the day missed
- **A session's summary** has the clock of each of its days in `days`, for [devices without its answers](#streak-and-calendar-on-another-device). In the review of a day a session goes by the clock of its answers

Neither table syncs. The server gets the empty columns with the next set-up, and a hard sync leaves the answers alone. A backup holds the clocks. An older build that restores it, or opens this database, works as it did and leaves its own answers without one. Restoring the file of an older build does not take the clock from answers that are still here, but the file of this build does if the same answers have none in it.

### Key functions

| Function                              | File                   | Purpose                                               |
| ------------------------------------- | ---------------------- | ----------------------------------------------------- |
| `endOfLogicalDayEpochDays(resetHour)` | `stores/simple-srs.ts` | Due cutoff for Simple SRS queries (epoch days)        |
| `endOfLogicalDayISO(resetHour)`       | `stores/simple-srs.ts` | Due cutoff for FSRS queries (ISO string)              |
| `getDayLabel(date, resetHour)`        | `lib/day-boundary.ts`  | Logical day of a time, as a label                     |
| `shiftDay(day, delta)`                | `lib/day-boundary.ts`  | The day so many days later or earlier                 |
| `getWeekday(day)`                     | `lib/day-boundary.ts`  | Name of a day's weekday                               |
| `countDays(from, to, resetHour)`      | `lib/day-boundary.ts`  | Logical days from one time to another                 |
| `sqlDayExpr(column, resetHour)`       | `lib/day-boundary.ts`  | SQL fragment for binning timestamps into logical days |
| `sqlAnswerDay(column, resetHour)`     | `lib/day-boundary.ts`  | The same for answers, each by its own clock           |
| `getDayShift(date, resetHour)`        | `lib/day-boundary.ts`  | The clock to store with an answer                     |
| `getLogicalToday(resetHour)`          | `lib/day-boundary.ts`  | Today's YYYY-MM-DD label                              |

### Sequential lists (`lib/study-place.ts`)

A list studied in order (`add_order`) has no schedule, only the learner's place in it.

- **The place is a word.** `lists.study_position` counts the words up to it, **as of the date of the list row** (`updated_at`): entries removed after that date were counted, those removed before were not. That number syncs, and from it any device can tell the word, as it can for a place stored by an earlier version. The device that wrote the row also notes in `app_flags` (`study_place:<list id>`) which entry the count stands for. The note holds only while the row has that same count and date
- **Whatever writes the list row has to write a count that is right by then**, since the new date says the removals so far are not in it. Wrap any `UPDATE lists` on a user's list in `changeList()`, or set the count itself. Restoring a backup does not yet: see the last point
- **Removing a word never writes the list.** A sync takes the newer version of the whole row, so on a device that has yet to sync it would undo the progress and settings made on another. The stored count is put right by the next word passed. So a page asks `readOrderProgress()`, which goes by the word, and not the count. An exported list has the right count (`countStudied()`)
- **Words to ask again** are noted too, until they are passed: those that were failed, and those that the dictionary lacked, since a fuller one may still be downloading. The next session asks them first, then goes on after the place. They are only known on the device they were met on
- **Words the dictionary lacks** are passed over, but the place moves only once a later word is passed
- **The bars on the Lists page** are read again each time the page comes into view (`loadProgress()` in `stores/lists.ts`), and only they: the words of the lists need not be counted for that. A sync that brings rows loads everything
- **Past the end the list is finished**, once no word to ask again is left. The session says so, and the list starts over only if the learner chooses it. `startOver()` looks once more whether anything is left to ask: another screen, a sync or a fuller dictionary can have changed that since. If words are left that the dictionary lacks, the session does not call the list finished, but it can be started over. Until 1 January 2027 it began again by itself, which looked as if all progress was lost
- **Starting over can be taken back by another device**, in a [built-in list](#built-in-lists): if that one passed a word meanwhile without knowing of it, or changed the settings, the larger place wins on both, as for any two changes, and that is the one from before. Who started over does so again. A device that changed nothing follows. In the user's own list the later change wins
- **The count begins anew with the round**, and the session says so beside the button. So "learned" is the place of this round, the same everywhere. Another device has the same place, but not the words that are to be asked again here. The note also has how often the list was finished before, which only this device knows. Reset Progress forgets that (`resetPlace()`)
- **How many words are left** (`readOrderProgress()`) is what the Study button and the statistics say: those after the place, and before it those to ask again. Words the dictionary lacks are among them
- **The counter and the bar count showings.** A failed word comes back at the end of the batch, and that showing adds one to the total at once: 2 / 10 becomes 3 / 11. So the last card is always the last number
- **What the dates cannot tell.** The place read from another device's row is off by one word for each word before it that was removed on one side of the row's date while the count was made on the other. That happens when: the word was removed on one device, and later another device, which had not synced the removal yet, passed a word or changed the list; the same word was removed on a second device too, after the first had counted without it, since the later removal date wins; an app from before `changeList()` changed the list after a removal; or the clocks of the devices differ by more than the time between the two. The first and the third were so before this note existed. The second asks words again that were passed. With clocks that differ, a removal on the device that is ahead asks passed words again, and one on the device that is behind skips words, as it did before. Restoring a backup can also give a list row a new date with its old count, which skips one word for each word removed. Only the word itself on the synced row would settle all of these, which needs a column

### Going back in a session

Rating an earlier card again (`reRateCard()` in `app/(tabs)/lists/study.tsx`) gives that card and all rated after it the schedule they had before, and then stores the new rating. So it is refused, with a message, if one of them has changed elsewhere since: on another screen, or on another device whose answer a sync brought. The screen notes what each answer made of its card (`answeredToRef`). `findChangedElsewhere()` goes back from how the card is in the database, and each answer has to lead to how the one before it left the card. So a change is also found if the card was answered here once more after it. A list studied in order has no cards. There `undoInPlace()` lets the place stand if it was moved elsewhere.

### Streak and calendar on another device

Answers stay on the device where they were given: after four years there are 420,000. What the others show of them comes from the summaries of the sessions, which do sync (`lib/session-days.ts`).

- **What a summary has of it.** `days` in `practice_sessions` holds for each study day of the session `[day_shift, first, last, answers, correct, helped, ms]`, the times in seconds and the days by the [clock of the answers](#the-day-of-an-answer). The start and the length of a session would not do. One that is begun in the evening and finished in the morning is of two days, and one that was only left open is not
- **The rule.** Where a session's answers are on the device, they count, and else its summary. So none counts twice, also once a backup brings the answers later. If a backup has only some of a session's answers, only those count
- **Where it counts:** the streak, the calendar, the Today card and the review of a day, for one list and for all. That review has no words of such a session and says so. The leeches, the mix-ups of a day and the weak words of a Smart Review go by what was answered on this device
- **Sessions without a summary,** as the app was ended meanwhile, and the drills of the course, get one at the next start, made from their answers (`makeMissingSummaries()`, `db/missing-summaries.ts`). Its id is made of the time of the last answer and the id of the session, so two devices that restored the same backup make the same one. The next sync sends it by its id, as its date is old. If the session went on after all, as in another window of a browser, it stores its own, and that replaces the one that was made (`isReplaced()`). If the app is ended again before that, the next start makes a newer one
- **A cleared history** stays cleared: none is made of a session that ended before, and the next sync drops those made by a device that had not heard of it yet. As before, a device keeps its own answers when another one clears the history, and shows them. A session that goes on over the moment of the clearing ended after it, and so its summary has the answers from before too
- **Summaries from older builds** have no `days`. They count from their start, for as long as their answers can have taken, by the device's clock of now, and without those after help. So a session over the reset hour can be a day short or one too long
- **Older builds** leave the column alone. A device that fetched summaries on such a build fetches their `days` after the update (`fetchColumns()`)

### Practice statistics (`lib/practice-stats.ts`)

- **A session's summary** (`practice_sessions`) is stored when the session is done, and also when the study screen is left with at least one answer given. An app that is closed or killed on the study screen stores none, and neither does one whose database refuses the write as the screen is left. The next start makes those up (see [below](#streak-and-calendar-on-another-device)). The answers themselves are stored one by one, so those are never lost. The games store theirs when they are finished, given up or left (`lib/game-session.ts`). A typing game that is left without X stores none yet, as it goes on when it is opened again, and no game does whose app is closed or page reloaded meanwhile
- **The clock of a game stands still** (`lib/game-clock.ts`) while the app is in the background, another page is in front or the game is left. Connect pauses for the same. So a session's `started_at` is not when it began but the time it ended less the time it was played, as the sync goes by the sum of the two
- **The Connect game** stores an answer for each word: right as it is matched, wrong as it runs out. What is still up at the end is neither, and so is what runs out before the first swipe, when nobody is playing yet. An ordinary game of 90 seconds has about 23. The time of an answer is that since the one before, as several words are up at once
- **Right after help** (`assisted`, such as with the reading shown) is practice: it counts for the reviews, the streak, the calendar and the time. It is in no accuracy, neither as right nor as wrong, since typing what is shown proves nothing. A mistake is one with help too. That the reading came up as a word was done wrong is no help: who goes back to it with Backspace on an empty field and mends a typo knew the word, and the field hides the reading again. If On or Auto shows it there before the word is right, that is help as ever. The summary of a session leaves answers after help out of `total_items`, which the cloud has no other way to know. Summaries from before January 2027 counted them as if they had been wrong, so `getRecentSessions()` takes the numbers from the answers where there are any
- **A session that crosses the reset hour** is in the review of both days. Each shows the answers given on it and that part of the duration which matches its share of the answers. The daily totals go by answer, and only the number of sessions by their `started_at`
- **Every answer is an event** (`practice_events`), of a kanji too since 29 December 2026. Kanji all have the `entry_id` 0, so tell words apart by `entry_id` and `kanji_literal` together (`isWordIn()` in `lib/list-scope.ts`)
- **An FSRS answer is stored twice,** as a review (`review_logs`) and as an event. `answersWith()` counts it once: all events, and those reviews that no event of the same word follows within 30 seconds. The app stores the event right after the review, and no learning step is shorter than a minute. Reviews without an event are the answers from before March 2026, those to kanji from before 29 December 2026, those that came with an imported list, and the "Again" that adding a mixed-up word to the reviews writes, which nothing tells from an answer
- **Smart Review** ranks the flagged words by their flags and by the wrong answers that `answersWith()` finds, so those of every mode count, simple SRS too. It gives the flagged words along, since choosing them from all answers afterwards takes over ten times as long
- **Answers in a Smart Review** count for the list it was made from. It is studied as a list of its own (`_smart_<list>`) and its answers and sessions are stored under that, so whatever asks for the answers of a list goes through `answersOf()` (`lib/list-scope.ts`), which names both. `lib/doubled-words.ts` does not, as it asks how far the list itself was studied. The schedule of the list stays as it is, and no word of it is begun
- **Answers in Marked for Review** use the same: each is stored under the `_smart_<list>` of the list the word was flagged in, so it counts for that list, also if the word was removed from it since, and weighs in the ranking of its Smart Review. Of several flags of a word in the session the newest decides. Which list that is stands in the description of the temporary list (`_marked_<time>`, `listFlaggedIn()` in `lib/smart-review.ts`). The session's summary goes there too if all its words were flagged in one list. Otherwise it stays under the temporary list, and shows only for all lists together. Answers from before 30 December 2026 stay under the temporary list
- **The time these take does not grow with the history** for all lists together. For one list its answers are found by the list, so all of them are read, and its leeches need them all. What is asked of a day goes by the date first (`aroundDay()`), as no index helps with the study day of an answer, and the answers of a session are found by `idx_practice_events_session`. The streak of all lists jumps from the first answer of a day to the first after that day (`readStudyDays()`, `idx_practice_events_clock`). `lib/practice-stats-long-history.test.ts` holds both to what reading every answer gives, and fails if one of them reads through all
- **The leeches load last** on the statistics screen, as they need every review of the list: the index `idx_review_logs_card_answer` holds all that the query reads of them. To tell which answers are there twice takes longest, so `findMaybeLeeches()` first finds the few words that were wrong often enough. While a sync has the screen load again, the numbers stay until the new ones are there
- **Leeches** are words that are in the list now. The history of a removed word stays, but does not make it a leech
- **New cards:** opening an FSRS session gives every word a card, so a card in state 0 counts as new, like a word without one
- **Reset Progress** (below the statistics of a list) resets the schedule of the list's cards, or the place in a list studied in order. Events, reviews and session summaries stay, as they do for a deleted list, and so do the streak, the activity and the leeches. No scheduler reads the reviews
- **One answer counts as 60 seconds at most** (`ANSWER_LIMIT_MS`), and a session as 60 seconds for each answer. Those after help are in no summary, so they are counted from the answers on the device. On another one a session of nothing else has no limit, and a mixed one can show less time than it took. A card turned over and answered 8 hours later counted as 8 hours of practice. The limit applies as the statistics are read, so it also corrects what is already stored, and `response_ms` and `duration_ms` keep what was measured (the sync needs the latter to tell when a session ended)
- **No time below zero.** If the clock is set back while a card is open, the answer is stored without a time and a session lasts 0 at least. Rows stored below zero before that count as 0 when they are read
- **Why 60.** Answer times never leave the device, so there is no set of real ones to measure, and the limit follows from what an answer consists of. For flashcards the time runs only from turning the card over to rating it. For typing it runs from the question: of the 22,575 readings in `data/jlpt-words.csv` the median has 4 kana, 99% have at most 9 and the longest has 22, which is 22 seconds at a slow one kana a second. The slowest is writing a kanji: of the 3,165 in `data/rtk-primitives.json` the median has 11 strokes, 99% have at most 21 and the longest has 29, so 21 to 29 seconds at one stroke a second. 60 seconds leaves twice that for recalling it, and an answer left lying costs a minute, not a day

### Due cards on the Lists page (`db/due-counts.ts`)

`countDueByList()` counts for all lists in one query, each in its own mode, and gives the number that the session of the list would show at its top. Only cards whose word the installed dictionary lacks are counted too, here and on the Study button, and the session leaves them out. `useDueCounts()` asks it at each visit to the page, after a sync and as a study day begins. A list studied in order has no due cards, and neither has a lesson of the course with no mode chosen yet: its cards are due in the Review of the course.

### Simple SRS (`stores/simple-srs.ts`)

Simple spaced repetition with a day-based epoch and fixed interval multipliers.

**Card states:**

- `NULL` `s` → New (never seen)
- `s:0` → Learning/lapsed (needs 3 correct in a row to graduate, counted in
  `simple_run` on the card)
- `s:1` → Graduated (scheduled for future review)
- `simple_relearning` → 1 while a card is recovering from a lapse, cleared by the
  re-graduation that pays for it

**Interval parameters:**

- Initial interval: 1/3 day (~8 hours)
- Correct: interval × 1.9 (chain: 0.33 → 0.63 → 1.20 → 2.29 → 4.34 → 8.25 → 15.68 → 29.79 → 56.61 → 107.55 → 204.37 → 365)
- Easy: interval × 2.6125 (1.9 × 1.375 bonus)
- Lapse: the interval is preserved on the failure itself and halved **once**, on the
  re-graduation that follows (`simple_relearning`) — never again. Scoping that to
  `lapses > 0`, a lifetime counter, ratcheted every card that had ever failed down to
  the floor; see [simple-srs-decisions.md](simple-srs-decisions.md)
- Max interval: 365 days
- Due dates stored as fractional days since 2001-01-01 (Mac/Core Foundation epoch)

**Session behavior (`app/(tabs)/lists/study.tsx`):**

- **Dynamic deque**: maintains ~10 active cards at a time, pulling from pools as needed
  - Two pools loaded at session start: due cards (priority) and new cards
  - Both pools are loaded by `loadSimpleQueuePools` in `db/simple-queue.ts`, which is where
    the SQL lives so a test can run it rather than a copy of it
  - The new pool is capped at `lists.new_per_session` (default 10), read from the row
    in `readSimplePools`, less the unseen cards this session has already answered — so
    "Continue Studying" tops the session up to the cap rather than granting another one.
    "Study 10 more new cards" at the end does grant one: it clears what the session counted, as
    opening the list again does, and nothing of a schedule is different.
    Smart Review and the flagged-cards list are exempt (`isEphemeralListId`), since both are
    assembled on purpose and are entirely new. Only answers since the reset hour count: a
    session that runs over it gets the new day's cards
  - A card finished today is not due again today, however short its interval, whether the session
    goes on or the list is opened again. The session and `DueCardsSection` both take the due date
    from `getSimpleDueDate()`
  - The due pool is loaded in two parts: graduated cards due today, uncapped — that is the
    real review load — and cards still in learning, capped at `learningCapFor()` (three
    times `new_per_session`), ordered most-recently-answered first and placed at the head
    of the queue. A deck left by the uncapped session has thousands of stage-0 cards all
    due at once
  - The list's Study button and `DueCardsSection` count with `countSimpleCards()`, which runs the
    queries of the session. So the button says the number that the session then shows at its top
  - When active deque drops below 10 pending cards, pulls more from due pool first, then new pool
  - This naturally introduces new cards as the deque thins out
- **One answer at a time**: taps go through `answer()`, which drops a second one while the first is being stored, and tells the learner if it could not be. Going back and rating again takes back every later answer: the card, its review log, its practice event, its timer, the confusions it recorded and the flag that Hard set by itself. If there is a later answer, the learner is asked first
- **No answer to a card just shown**: a tap or a key within 300 ms (`STRAY_TAP_MS`) of a card coming into view is the second of a double tap meant for the card before, and is dropped. The same goes for the 300 ms after the menu or a dialog closed, as either lies over the rating buttons, but not after Cancel in the action sheet that is the menu on iOS. So is a key that repeats because it is held down. A tap is not queued for later either
- **Reloading the queue** mid-session (a setting saved, statistics cleared, the next batch) goes through `reloadQueue()`, an effect, so that it sees the settings just saved
- **Missing cards**: `addMissingCards()` (`db/missing-cards.ts`) gives every word of the list a card when an SRS session opens, and as its end page counts what is left. Another device may have made one too, or a sync may still be bringing it. So until it is studied such a card is dated 1970: it is not sent, and it gives way to any other card for the word. `dropSpareCards()` does that before every SRS session, for any card without progress. Two cards with progress both stay: devices choosing between them could each delete the other's. A session already open can hold the card that was dropped, so each answer first looks for the one the word still has (`readLiveCard()`)
- **Kanji of the course** get their cards as a node is crowned, so `addMissingCards()` leaves a lesson alone once it has one. `addCrownedCards()` gives a crowned node those it lacks each time the Learn tab or the path is opened. Early versions could crown a node without them. And two devices that each took back their answer to a kanji before syncing can each drop the card that the other kept. A kanji removed from its lesson stays without on that device (the words of built-in lists do not sync). After the flashcards are deleted in the settings, the crowned kanji come back as new cards, as the words of other lists do
- **Re-queue**: failed/learning cards push to back of the active deque (~10 cards away, not 300+)
- Graduated cards (stage 1) pass in 1 correct answer → recalculate interval, removed from session
- New/learning cards (stage 0) need 3 correct in a row to graduate, counted in
  `simple_run` on the row — it used to live in a screen ref, so a card answered once a
  session never graduated at all
- **Continuous session**: no checkpoint screen — session flows until all pools and deque are exhausted
- **The top of a session** (`lib/session-progress.ts`, in FSRS too) counts the cards that are done for
  today, "12 / 20 due · 3 / 10 new", as the Study button names them. Smart Review and Marked for
  Review have only "3 / 10": their cards look new, but the learner knows the words
  - The bar counts the right answers still needed: one for a card under review, three for a new one
    here, and in FSRS as many as the scheduler asks (`fsrsStepsLeft()`): two with the default steps.
    So it moves before the first new word is done. Here it goes back when a new word is failed. In
    FSRS it stays, as a wrong answer there leaves no more to do than a right one. A due card that is failed does not take it below
    where it was
  - The bar and the number of due cards turn green once those are done, also while new ones are left
- **The top of a session in order** is "40 / 200 studied": the words of the list that were passed, as
  "Studied" in its statistics and what "Study (160 left)" leaves. A failed word counts once it is passed
- **The end of a session** has "Continue Studying" only while there is something to ask,
  such as failed cards beyond the cap, and offers the new cards beyond the limit. `lookAhead()` counts
  both, and counts again when the page or the app comes
  back, after a sync and as a study day begins
- Session length is dynamic — failing cards extends the session, new cards trickle in continuously

**Repair:** `db/simple-repair.ts` lifts cards the pre-fix lapse rule ratcheted to the floor.
It runs once per device, keyed to an `app_flags` row — not as a migration, and not on every
launch, because the clause also matches cards the fixed engine honestly leaves at the floor.

Scheduling changes here are measured by simulating a deck through `nextSimpleReview` itself,
with `yarn simulate:srs`; [simple-srs-decisions.md](simple-srs-decisions.md) records what has
been decided, the numbers behind it, and what was measured and rejected.

### FSRS (`ts-fsrs` library)

Full FSRS 5.0 implementation via `ts-fsrs`. Uses the same logical day cutoff for due cards.

`ts-fsrs` itself counts the days between reviews by the date in Greenwich. So answer and preview
a card only through `reviewCard()` and `previewIntervals()` (`stores/srs.ts`), which have it count
study days: [simple-srs-decisions.md](simple-srs-decisions.md#fsrs-counts-study-days-2026-12-29).

**New words a day (`db/new-words.ts`):**

- An FSRS list begins at most `lists.new_per_session` new words a study day, 10 by default. It is the
  same column that simple SRS takes for each session, with its own label in the settings. A list
  switched between the two modes keeps its number, and what was learned in one is new to the other
- **Counted are the words of the list that had their first answer in this study day**, on any screen,
  and on any device whose cards a sync has brought. A word whose first answer is taken back, or
  whose progress is reset, is new again. One removed from the list since still counts
- **Reviews do not sync, so a card itself has to tell** that it was begun today elsewhere: its last
  review was today, no day lay between its last two answers (`elapsed_days` 0) and it was never
  forgotten (`lapses` 0, which says nothing of a card once studied in simple SRS). A review stored
  here goes before that: a first one of today says yes, one of an earlier day no
- **What that gets wrong.** A day has fewer new words than it should for: a word begun on another
  device on an earlier day, left in its learning step overnight and answered twice today; one once
  studied in simple SRS that is forgotten and answered again today, if no older review of it is
  here; and the words of an imported file whose history was made on the same day. It has more for a
  word begun today on another device if it was begun here before its progress was reset, or if it
  was failed in simple SRS and that was then reset or left out by an export
- Due cards come first, then the new words in the order of the list. When these are used up and
  nothing is due or awaited, the end of the session offers as many again. That adds to today's limit
  on this device only, noted in `app_flags` (`extra_new_words`)
- The list page and `DueCardsSection` count the new words a session would ask (`countNewWordsToday()`),
  the latter in a row apart from the due ones. Study stays on while a list has any new word left, or nobody could
  get to the offer of more
- **No limit** for the review of the whole kanji course, nor for flagged words and Smart Review. A
  lesson opened as a list has one, and words begun in the review of the course count in it

**Learning steps in a session (`app/(tabs)/lists/study.tsx`):**

- A card in a learning step comes back on a timer, behind the card in view. When nothing else is
  left the screen waits for it. That holds for a card just answered and for one that a load of the
  queue finds in its step: a list opened again, a changed setting, "Continue Studying"
- **"Review Now" on that screen** brings the next card and all that are due within 20 minutes of it
  (`REVIEW_AHEAD_MS`), in the order they are due. Later ones, those whose step ends after the study
  day and cards under review stay where they are. Cards that cannot be read go on waiting. See [simple-srs-decisions.md](simple-srs-decisions.md)
- **A session waits only for its own study day.** A card whose step ends after the reset hour still
  comes back while the session goes on, but does not keep it from ending. Once it has ended the
  card is due when a session is next begun
- The list page counts the cards the session waits for as due (`countDueCards()`), or its Study
  button would be off while they are the only ones. The Review pane of the kanji course says when
  the next one comes instead
- Steps of a day or more never come this far: `ts-fsrs` makes such a card a review card. So no
  timer is set for longer than a day
- **The list on two screens** (one in Lists, one in Learn): a card whose due time has changed when
  its timer ends was answered on the other one, and waits for the new time or is gone. A screen
  that comes back into view loads its queue anew if a card it still holds was answered elsewhere,
  in both SRS modes. It can then no longer go back to the cards rated before

## Scripts

### Release Workflow

Releases use the shared `@tradersamwise/eas-release` CLI. Two paths, chosen by what
changed. Always bump the version first, then ship.

```bash
# OTA update — JavaScript / asset changes only
yarn version:bump-ota && yarn update              # testflight
yarn version:bump-ota production && yarn update:production   # production

# Native build — native deps, Expo plugins, permissions, icons, splash, native config
yarn version:bump-build && yarn build:testflight   # testflight
yarn version:bump-build production && yarn build:production    # production
```

Decision rule: OTA covers JavaScript and assets. A native rebuild is required for
native dependencies, Expo plugins, permissions, icons, splash screens, build
profiles, or any native configuration — anything that changes the native binary or
its Expo runtime fingerprint. `bump-ota` enforces this: it aborts if the Expo
runtime version changed since the last native build, because an OTA can only target
the runtime already installed on the device. `bump-build` increments the build
number, resets the OTA counter to 0, and updates native version files.

`yarn eas build --local` makes the same build on a Mac, free of charge. Two traps:

- **A new capability**, such as Sign in with Apple: with an App Store Connect key, `eas-cli` 20 says "Synced capabilities: Enabled" although Apple refused, hides the error and signs with the old profile. Look at the app's identifier at Apple first. If it is not on there, switch it on (`POST /v1/bundleIdCapabilities` takes the key). Then `eas-cli` finds the profile invalid and renews it.
- **`brew install fastlane`** can bring a newer Ruby, with which the installed CocoaPods does not start. Try `pod --version` after it, and mend it with `brew upgrade cocoapods`.

#### Updates for two builds

After a build with native changes, phones that still have the one before go on getting updates, from a branch of their own. Both are published to the same channel: a phone only takes an update whose `runtimeVersion`, such as `1.0.0-27`, is that of its build.

- **The newest build** gets its updates from `master`, as always.
- **The build before** gets them from a branch `ota/build-<N>`, made from the last commit on `master` before the native changes. It is `master` but for what is native: `app.config.js`, `eas.json`, `plugins/`, `modules/`, `ios/` and `lib/version.ts` stay as they are there. `patches/` comes from `master`, as a patch of JavaScript has to go out; only a change to a native file in it stays behind. The branch counts its updates by itself, and is never merged back. For each update:
  1. `git merge --no-ff --no-commit master`. Without these, the first merge only moves the branch to `master`, and it becomes the newer build. Git takes `master`'s native files without a conflict, so give those listed above the content they have in `HEAD`, without the files that are new in `plugins/` and `modules/`, and `git add` them. Commit once `git diff --cached -- app.config.js eas.json plugins modules ios lib/version.ts` shows nothing. A test that reads them has to fit them: on the branch of build 27, `test/public-pages.test.tsx` goes without `Name`, which only build 28 declares to Apple.
  2. `yarn install && yarn check:ota-native-deps`, then push and wait for CI, which runs for `ota/` branches too.
  3. `yarn version:bump-ota && yarn update`. Back on `master`, run `yarn install` again.
- **`yarn check:ota-native-deps`** compares with the build that `lib/version.ts` names, so it says on that branch what is still of the newer one. A native package that came since may only be there if the app asks whether the build has it before it loads it, and tests hold that: `ASKED_FOR_FIRST` in the script names it and them.
- **The dictionary** and the server are the same for both, so neither may ask for the newer build.

`bump-ota` sees only the runtime version, which is the build number. What tells native changes
is `yarn check:ota-native-deps`, which both update commands run first. It compares the checkout
with the last commit that released the build ("chore: release Build N"), and refuses with the name of each
difference:

- the version of every linked native package, also of those only another package asks for, and
  native modules in the app's own folders
- the app config as Expo reads it, with its icons, except `extra`, `experiments` and the parts
  for Android and the website
- the files in `plugins/`, the native files in `patches/`, the settings of pods in
  `package.json`, and the iOS settings in `eas.json` of the profile the update is for

It says nothing about a native package that is gone, as an update does without it, nor about the
share extension, whose script an update leaves as it is on the phone. Look yourself at what Jiten
does not use so far: `locales` in the app config, `react-native.config.js`, `cng-patches/`, a
patch of Expo's own build tools, and variables or hooks for a build. Native code in `packages/`
would be refused each time, as a workspace is not in `yarn.lock`.

The reader page (`packages/reader-webview/bundle.ts`) is generated and gitignored, and
the app and the page have to match. An OTA bundles this checkout, so both update
commands rebuild it first. A native build is bundled on the EAS machine, where
`postinstall` rebuilds it from the uploaded sources.

`postinstall` also applies `patches/`. Right before that, `scripts/own-patched-files.mjs` gives each
patched file that is a hard link a copy of its own, as another checkout can have the same file.

Dictionary deploys ride on this flow — see the OTA notes in the dictionary section
below, which additionally gate on `DICT_BASE_VERSION`.

### Dictionary Database

```bash
yarn migrate:dict   # Apply incremental dictionary migrations (the normal workflow)
yarn build:counters # Take the counters of jiten-data into the extended data
yarn publish:dict   # Upload dictionary assets to GitHub release
```

The dictionary lives in `assets/` as six database files plus a manifest:

- `dictionary.db` — full dictionary (~120MB): all entries, kanji, kana, senses, pitch accents, FTS index
- `dictionary-mini.db` — mini dictionary (~32MB, ~13MB compressed): common entries (~22.5k) + all kanji tables. This is what users download at the gate — the full DB downloads in the background afterward.
- `dictionary-audio.db` — word audio (~190MB): MP3 BLOBs for pronunciation
- `dictionary-extended.db` — extended data (~112MB): synonyms (WordNet), names (JMnedict) with FTS5.
  `names.name_freq` says how often a spelling is read each way when it names a
  person, built by `yarn build:name-freq` from `data/name-frequency.tsv` — see
  [data/README.md](../data/README.md) for its sources, limits and how to
  regenerate it, and [reader-lookup-decisions.md](reader-lookup-decisions.md)
  for how the reader uses it. Also the counters, see [below](#counters).
- `dictionary-strokes.db` — stroke order (~10MB)
- `dictionary-course.db` — the kanji course (~5MB), for accounts with [its flag](#without-the-course-rtk)
- `dict-manifest.json` — version, file sizes (full + mini + compressed), and download URLs

#### The course file

`dictionary-course.db` has the number, keyword and lesson of each kanji (`frames`), its primitives and the synonyms of the keywords. `yarn build:course` moves them there out of the dictionary and the strokes database, and checks every row. If the file is there already, as once it is published, it only empties the strokes database. The columns `heisig_*` and the tables `kanji_primitives`, `primitives` and `keyword_synonyms` stay where they were, empty: apps from before ask for them, and without them their kanji search, their sorting and the making of their lists fail. The app reads the course from its own file only, also beside an older dictionary that still has it.

It downloads in the background like the strokes and the extended data (`PARTS` in `db/dict-download.ts`, `takePart()` in `db/provider.tsx`), by the same rules for Wi-Fi, versions and what breaks off, and with these of its own:

- **With the flag** it comes right after the full dictionary. If the flag comes during the other downloads, or the user wants the course tried again, it is fetched beside them (`takeCourseNow`). The installed one stays open until a newer one is there, and as the same object, since an open lesson starts over with another one.
- **Without it** the course is null at once, and the file goes, also one that was left behind. A download under way ends first, and is then deleted. The version is written last and removed first, so whatever breaks off counts as missing, on web also where two windows did both.
- **Until it is there** `CourseNotReady` stands in its place: it is being downloaded, waits for Wi-Fi, or could not be downloaded, with a button to try again.

So it has to be published before an app that reads it goes out.

Kanji are found by meaning and reading if they have a grade, a JLPT level or a frequency rank, or are in `db/also-listed-kanji.ts`. Those 253, such as 鰻, were found by their number in the course before.

#### Mini DB architecture

The mini DB is a **derived artifact** — never edited directly. It's rebuilt automatically from the full `dictionary.db` by both `yarn build:db` and `yarn migrate:dict` using the shared `buildMiniDb()` function in `scripts/lib/build-mini.ts`.

The mini DB contains:

- All entries with `common = 1` (~22.5k words) and the [15 others with a level](#jlpt-levels), all marked as common, plus their kanji, kana, senses, and pitch accents
- All kanji tables verbatim (kanji_characters, kanji_radicals, kanji_similarity)
- FTS indexes for glosses and kanji meanings
- `dict_meta` table with version info

On first install, users download only the mini DB (~31MB; the compressed sizes in the manifest are not what is fetched). The full dictionary downloads as the first background task. Once the full DB is ready, the provider swaps it in atomically (open new → swap refs) and marks it via `dict-db-full` in AsyncStorage. If the download is interrupted (app close, network drop), it retries on next app foreground via the visibility handler.

**What is under way goes on as the full dictionary comes.** A new user is often in their first session by then. So a study session keeps its cards, its numbers and the card that is turned over (`app/(tabs)/lists/study.tsx`), and only a queue that was still being loaded is loaded again. The words that only the full dictionary has come once the session is at its end or waits for a learning step, as far as the limit of new words allows. An effect that depends on `dictDb` runs again at that moment: on a page with something under way it must not begin anew.

Words not in the mini DB show a placeholder message ("This entry will be available after the full dictionary downloads") in `WordDetail.tsx`. Where a search or a tap in the reader finds nothing, and in Settings, `SmallDictionaryNote` says that only the most common words are here, and what the full dictionary waits for. A tap can also find just a part of a word that is not here (合った of 受け合った), so below each word found in the reader `SmallDictionaryLine` says so in one sentence, until the user hides it for as long as the book is open.

#### Two-tier versioning

The dictionary uses two version constants in `db/dict-version.ts`:

- **`DICT_BASE_VERSION`** — the version of the published `dictionary.db` on GitHub. Bump this only when a full re-download is required (large schema changes, new tables with blob data, FTS rebuilds).
- **`DICT_VERSION`** — the effective version after client-side migrations. Bump this ahead of `DICT_BASE_VERSION` for lightweight changes that can be applied on-device without re-downloading.

Client devices compare their local version against both constants:

| Local version                               | Action                                       |
| ------------------------------------------- | -------------------------------------------- |
| `== DICT_VERSION`                           | Ready, no action needed                      |
| `>= DICT_BASE_VERSION` but `< DICT_VERSION` | Run client-side SQL migrations (no download) |
| `< DICT_BASE_VERSION`                       | Goes on with it, and is asked to update it   |
| missing                                     | Download from GitHub                         |

Only the last row keeps the user out of the app (`DictDownloadGate`): there is no file to open. In the others the installed dictionary opens without waiting for the network.

**A dictionary below `DICT_BASE_VERSION`** is used until the new one is there, without a connection too. Of the client migrations it gets those below the base and none above, or it would pass for a newer one. `isDictOutdated` has `DictUpdateOffer` say that this version of the app needs a newer one, and then it has no "Not now". So the base cannot be relied on: what reads a new table or column must do without it, as for a word's commonness. Builds before OTA 56 deleted such a dictionary at the start and kept the whole app shut until the next download.

A published version above the local one is offered beside the app, on the start page of the dictionary, where "Not now" hides that version, and in Settings (`components/DictUpdateOffer.tsx`). Its button names all that the update downloads: the full dictionary, and the audio if that is newer (`sizeOfUpdate()`). The tap is the yes to that size, so the dictionary comes at once on mobile data too (`downloadUpdate()`), and not the mini one first: that would take the place of a full one, and whoever then has no Wi-Fi, no room or no patience would have fewer words than before. The installed dictionary stays until the new one is stored whole and, on a phone, has been opened. On a phone the checked file is renamed to `.ready` first, and whoever asks for the installed one finishes the exchange (`finishInstall()`), since iOS deletes the old file before it moves the new one. On web only the size of each part and the header are checked before the new one is stored, as opening it there would take the memory for a third copy. Whoever has only the mini dictionary and no room for the full one gets no update. The version is written last, so an update that fails or breaks off leaves the old file, its version and the offer. On web only a download writes the version: a start that did so too could put the old one back over it. An update that is stored but does not open is used from the next start on, which the same card says. Whoever still has only the mini DB gets no offer while the full one, which is the new version, downloads by itself.

On web the copy that an update or the full dictionary replaces is not closed, as a query may still be reading it. It takes memory until the next reload.

```bash
yarn check:dict   # Compare local vs published dict version
```

The pre-commit hook and `yarn update` (OTA) both block if `DICT_BASE_VERSION` is ahead of published — preventing deploys that would break devices.

#### Updating the dictionary

There are two types of dictionary updates:

**Minor update (client-side migration)** — for ADD COLUMN, small data updates, new indexes:

1. Create a build-time migration: `scripts/dict-migrations/NNN-description.ts`
2. Run `yarn migrate:dict` to apply it to your local `assets/dictionary.db` (this also rebuilds `dictionary-mini.db` and updates `dict-manifest.json` automatically)
3. Add a matching client migration in `db/dict-client-migrations.ts` with the SQL statements that will run on user devices
4. Bump `DICT_VERSION` in `db/dict-version.ts` (leave `DICT_BASE_VERSION` unchanged)
5. Deploy via OTA (`yarn update`) — devices apply the migration in-place, no download needed

**Major update (full re-download)** — for new tables with large data, FTS rebuilds, audio changes:

1. Create a build-time migration and run `yarn migrate:dict` (rebuilds mini DB + manifest)
2. Bump both `DICT_VERSION` and `DICT_BASE_VERSION` in `db/dict-version.ts`, to a number above every `DICT_VERSION` that has shipped: a phone that client migrations brought to 27 is never offered a dictionary published as 27, so the next one is 28 or higher. If no migration has that number, add an empty one, as `023-version-bump.ts` is
3. Run `yarn build:counters`, and `yarn publish:dict` to upload to GitHub (publishes all six files)
4. Deploy via OTA — devices go on with [the older dictionary](#two-tier-versioning) until their user updates it. Apps that do not have the OTA yet offer the published dictionary as an update

If the app works with the older dictionary as well, leave out steps 2 and 4: `yarn migrate:dict` applies every migration there is, also above `DICT_VERSION`, and all apps offer the result as an update. Versions 28, which empties the columns of the course, 29, which adds `jlpt_list_level`, 30, which [corrects levels](#jlpt-levels), 31, which [orders the word lists](#built-in-lists), 32, which [says how common a word is](#jlpt-levels), 33, which [says how nouns are counted](#counters), and 35, which takes kana and other signs out of the similar kanji, are such. 34 is kept for going back from 33. For 28, run `yarn build:course` before it.

#### How migrations work with the mini DB

The mini DB is always regenerated from the full DB — never migrated independently. The workflow:

1. Write a build-time migration that modifies `dictionary.db` (e.g., add a column, change data)
2. `yarn migrate:dict` applies the migration to the full DB, then calls `buildMiniDb()` to regenerate the mini DB from scratch
3. Both DBs are always in sync because the mini is derived from the full

If a migration adds a column to a table that exists in both DBs (e.g., `entries` or `kanji_characters`), you only write the migration once against the full DB. The mini rebuild copies the new column automatically. `buildMiniDb()` uses dynamic column detection via `PRAGMA table_info()` to handle schema differences gracefully — missing columns are filled with NULL.

#### Client-side migrations

Client migrations live in `db/dict-client-migrations.ts` as an array of `{ version, description, sql[] }` objects. They run on-device after the app opens the dict DB, bridging the gap from `DICT_BASE_VERSION` to `DICT_VERSION`.

Guidelines for client migrations:

- Keep SQL simple: `ALTER TABLE`, `CREATE INDEX`, `UPDATE` with embedded data, small `INSERT` batches
- Embed data directly as SQL VALUES for small datasets (<10KB)
- Each migration runs in a transaction — if it fails, it rolls back and stops
- Off web they start from the version in the file's own `dict_meta`. The full dictionary is migrated as it is installed, since the version the app stores is the mini one's
- On web nothing is saved: those marked `inMemorySafe` run again at each launch
- Test with `yarn test` (migration runner has dedicated vitest coverage)

#### Stroke counts

They are KANJIDIC's first count, except for the 84 kanji in `db/stroke-count-corrections.ts`, where that is not the count of the form in the diagram. A full build, a dictionary already built and one already on a phone all take them from that list; web gets them with the next published dictionary. In 23 more kanji that have a count (`kanji_characters.stroke_count`) it still differs from the diagram (the length of `stroke_paths` in the strokes DB), and the MJ character table agrees with the count. Mostly the diagram shows another form there, such as 飴 with 14 strokes. The count of 耂 is that of 老. Strokes file 4, from an older release of KanjiVG, also has 參 with two strokes stored twice. File 6 has the diagrams of `KANJIVG_RELEASE`, as a full build makes them. So do not take the count from the diagrams alone.

#### JLPT levels

`entries.jlpt_level` is the level in `data/jlpt-words.csv`, and that of a jouyou kanji the easiest of the common words it is in, `setKanjiJlptLevels()` in `scripts/lib/kanji-jlpt.ts`. Both were corrected in version 27, for a dictionary already built and one already on a phone from the same list, `db/jlpt-level-corrections.ts`, and again in version 30, for a dictionary already built only: phones and the website get those levels with the next published one.

**A kanji has a second level, `jlpt_list_level`, by which it is listed and shown.** The ready-made JLPT lists of kanji and the badges go by it, furigana by `jlpt_level`. By the easiest word N5 has every kanji of an N5 word, as 椅 of 椅子, and is four to six times as long as the usual lists. Nobody publishes an official list since 2010, so it starts from the levels of the test before that, which KANJIDIC has (`jlpt_old`), `setKanjiListLevels()` in `scripts/lib/kanji-jlpt.ts`:

- The old levels 4, 3 and 1 are N5, N4 and N1. That makes 40 kanji of N5 words N1, as 傘 and the 鏡 of 眼鏡. They have no exceptions of their own.
- The old level 2 became N3 and N2. A kanji of it is N3 if it is in a common N5 word, or in four or more common words of N5 to N3, else N2.
- The jouyou kanji without an old level go by the same rule, and are N1 if no word of N5 to N3 has them.
- Only spellings that JMdict marks as common count, and the levels of words are those of `data/jlpt-words.csv`, not of the dictionary.

Version 29 adds the column and changes nothing else. There is no migration for a phone: with an older dictionary, on the website too, the app falls back to `jlpt_level` (`listLevelIn()` and `rowToKanjiCharacter()` in `db/kanji-search.ts`). Lists that are made already keep their words, and get only [what is studied in them](#built-in-lists).

**Furigana does not follow it.** Over hard kanji only it asks whether the reader knows the kanji from the words of a level, and 椅 is in 椅子. On 11,231 lines of Tatoeba and Bocchan the level of the lists would put furigana over 20,633 words with N3 to N1 on, instead of 7,774 by the words from version 30 on without the greetings, and over 4,999 instead of 1,022 with N1.

**Version 30 reads the list again** (`setWordLevels()`), as 22 did. Since then it has other levels for the words in `data/jlpt-audit-frequency.csv`: a word is not N5 or N4 for its frequency in novels alone, and 中国語 and 行ってきます are no longer N1. Those of `data/jlpt-audit-greetings.csv` are N5 or N4 now: おはよう was N2. 1,636 words change, 861 of them by two levels or more, and 15 basic ones get a level that had none.

| Words            |  N5 |   N4 |   N3 |   N2 |    N1 |
| ---------------- | --: | ---: | ---: | ---: | ----: |
| up to version 29 | 800 | 1500 | 3700 | 6000 | 10575 |
| from version 30  | 757 |  957 | 4490 | 6077 | 10309 |

- **The 15 are not common**, so the small dictionary, which has them for the lists of a new user, marks them so. Apps would take it for the full one otherwise, and say of a word that is still to come that there is none. Their spellings keep their mark, by which the website knows that they have no recording. An English search has them higher until the full dictionary is there: お皿 is 1st for "plate", then 9th.
- **They come with the published dictionary only.** There is no migration for a phone, and `db/jlpt-level-corrections.ts` stays as phones got it. Steps that order words by their level come after it.
- **A list that is made already keeps its words** and its count on the Lists page. The new levels are for lists that are made from then on. What a list that is there gets, and when, is under [Built-in lists](#built-in-lists).
- **`RARER_THAN_LISTED`** in `packages/japanese-reader/src/usage.ts` can go once phones have that dictionary.

**It also changes the levels of kanji.** Up to 29 every spelling of a common word counted, rare ones too: 吉い made 吉 N5, and 邦 (くに) 邦. With スペイン語 (西班牙語) at N5 now, 牙 would be too. Now only a spelling that JMdict marks as common does. Of the 2,136 jouyou kanji 287 are harder for it, 144 by two levels or more, and none easier. So many kanji have each level, and in the last line by the level of the lists:

| Kanji                             |  N5 |  N4 |  N3 |  N2 |   N1 |
| --------------------------------- | --: | --: | --: | --: | ---: |
| published, version 23             | 629 | 551 | 570 | 262 |  124 |
| the new list, all spellings       | 577 | 418 | 730 | 281 |  130 |
| from version 30, common spellings | 461 | 356 | 768 | 363 |  188 |
| `jlpt_list_level`                 | 103 | 181 | 436 | 362 | 1054 |

- **40 kanji have no common spelling** in a word with a level, 21 of them no word at all, and 𠮟 is outside the range of characters that the step reads. They go by their rank in newspapers, as those 22 did before: N3 up to 1,000, N2 up to 1,500, else N1. That makes 36 of them N1, 弐 and 頰 among them, and 茨, 栃, 曽 and 貞 N2.
- **Furigana over hard kanji only:** on 11,231 lines of Tatoeba and Bocchan 56 more words get it with N1 on, 213 with N2 and N1, 1,044 with N3 to N1, and none loses it. That was measured without the greetings.

**Do not raise the flags in `lib/seed-default-lists.ts` for new levels.** The JLPT lists of a user are made once and do not follow a later change. Raising `VOCAB_FLAG_KEY` or `FLAG_KEY` has every device look through its lists again, which adds words of the new levels at the end and takes none out. A new user, or a new device, gets the lists of its dictionary, [with what is studied in them](#built-in-lists). The page of each JLPT list says that levels can change and its words stay, as the level shown with a word or kanji can then differ from the list it is in.

**How common a word is stands in `entries.frequency`**, from version 32, for the words with a level. Before that the level stood in for it, in search and in taps in kana, and still does with an older dictionary: there is no migration for a phone. [data/README.md](../data/README.md#word-frequency-word-frequencycsv) says how it is made. It is computed from the levels in `data/jlpt-words.csv`, so after a change there run `yarn build:word-freq`.

#### Word origins

`kanji_characters.glyph_origin` is the "Glyph origin" of the English Wiktionary for the 3,000 kanji of the course, which every kanji page shows. Migration 25 asks for them, one page at a time, for about 13 minutes. Wiktionary turns some requests away; those are tried again, and if any stay without an answer the migration stops and names them, as they would be published as if there were none. Run it again then: what came is kept, as it is written there, in `.cache/wiktionary-glyph-sections.json`. So a change to `lib/wikitext.ts` asks for nothing again.

`wikitextToPlain()` knows the templates by name. The text ends before a sentence with another one, or with a picture in the middle, since that would have a hole, and what follows can speak of it. In brackets such a hole only takes the brackets away. "Recorded in Shuowen as", with a picture, only loses the "as". Eight of the 3,000 texts ended early, four do since January 2027. The server grounds its stories in the same text.

#### jiten-data public repo

The [jiten-data](https://github.com/TraderSamwise/jiten-data) repo hosts published assets:

- **Dictionary releases** — `dictionary.db`, `dictionary-audio.db`, `dictionary-extended.db` published via GitHub Releases. Devices download from here.
- **[jlpt-words.csv](https://github.com/TraderSamwise/jiten-data/blob/main/jlpt-words.csv)** — JLPT word classifications for all 22,575 common JMdict entries and 15 more. Generated by `yarn build:jlpt` (see `data/README.md` for methodology). Open-source drop-in replacement for Jonathan Waller's JLPT word lists. Canonical copy lives in `data/jlpt-words.csv` in this repo; manually sync to jiten-data when updated.

#### Publishing dictionary updates

After a major update, upload to the [jiten-data](https://github.com/TraderSamwise/jiten-data) GitHub release and to [the website's host](#the-websites-host) (requires the `gh` and `wrangler` CLIs, and `JITEN_CLOUDFLARE_API_TOKEN` and `JITEN_CLOUDFLARE_ACCOUNT_ID` in the environment):

```bash
yarn publish:dict
```

First run `sqlite3 <file> 'PRAGMA quick_check'` for each: a phone refuses a file for which that does not say `ok`, and goes on asking for it.

`scripts/publish-dict.mjs` uploads the files with a new version, compares each byte for byte at the address the released app uses (`EXPO_PUBLIC_DICT_MANIFEST_URL` in `.env.production`), puts all of them on the website's host and compares them there, and uploads the manifest last. An app that read a new version and got the old file would keep that one as the new version for good. If a file does not match after three minutes, it stops without the manifest, and no phone takes anything; run it again.

It uploads nothing when a file is missing, when `assets/dict-manifest.json` lacks a base, extended, strokes or course version or has a base below `DICT_BASE_VERSION`, when a size there is not that of the file, when the audio file has no audio, or when a file differs from the published one and has its version, since no app would fetch it. It says which. Changed audio needs a number above the published dictionary as well. `yarn build:db` writes the manifest without its `extended` and `course` sections.

**Before it, in this order**, with the published files and manifest in `assets/` (`gh release download v1 --repo TraderSamwise/jiten-data --dir assets --pattern 'dict*' --clobber`) and jiten-data cloned beside this repo:

1. `yarn build:counters`, if the counters changed
2. `yarn build:course`, until the strokes database is without the course
3. `yarn migrate:dict`, if there is a new migration

Each raises the version of what it changed. **To go back**, publish the old content under a higher version: no app takes a lower one.

##### The website's host

A page cannot read GitHub's release files, and the relay that it used for them was refused at random. So the website has files of its own: static assets of the Worker `jiten-dict-files` at Cloudflare, under `dict.jiten.tokyo` (`scripts/website-files.mjs`). On the free plan requests for them have no limit and cost nothing.

- **In parts of 25 MiB**, the most that it takes. Each file's name has the hash of its content, and its address in the manifest ends in `#parts=26214400`, by which the app joins them.
- **The recordings of the words in packs as well**, for pages that fetch only what is played: 1,409 packs of about 16 words, 127 KB on average (`scripts/audio-packs.mjs`). They are cut from `dictionary-audio.db`, and `audioPacks` in the website's manifest has their address and how many there are. The number of a word's pack is the remainder of its id divided by that, and `recordingIn()` (`lib/audio-packs.ts`) finds it there. The words with a recording are today exactly the common ones, and the app knows them by their common spelling, as the small dictionary marks 15 other words as common. A changed recording gives all packs a new address, and only the changed ones are uploaded again. The host takes 20,000 files, so not one for each word. The whole file stays beside them for pages from before.
- **From the very files that were just compared on GitHub.** The manifest there is that of the phones with those addresses added.
- **At once.** One deployment brings the files and the manifest, so no page sees a new manifest without its files.
- **If a run ends early, the website can be ahead of phones.** A new run mends that. It compares the versions with the website as well, and refuses another file under a version that pages may have.
- **The files of the version before stay** for the length of one version, for whoever is downloading them, and after a run that broke off those that it kept as well. `kept.json` there names them.
- **Only with access of its own.** Any `CLOUDFLARE_*` variable of the machine is kept from `wrangler`, as it is often for another account. The token comes from the template "Edit Cloudflare Workers", for the account that has `jiten.tokyo` and for that zone: it has to change Workers and their routes. Before anything is uploaded the script only sees whether it can read.
- **Read back whole**, with the header that lets a page read them. Only then do phones get their manifest.
- **No long cache times.** The host puts the headers of `_headers` on a 404 as well, so a browser could keep a missing part for as long. By default it asks with an ETag, which costs little.

If GitHub has every file already, the command goes to the website alone, as it does the first time. That time it can wait for up to half an hour, until the new name is known everywhere. The website uses the host by `EXPO_PUBLIC_DICT_MANIFEST_URL` of its own build, at Vercel, which says `https://dict.jiten.tokyo/dict-manifest.json`. That of phones, in `.env.production`, stays as it is: they cannot read files in parts. A page from before keeps its old address, which goes on working.

##### What apps download

The app downloads the mini DB first (blocking gate), then the full dictionary, the course for who has it, audio, strokes, and extended data sequentially in the background (WiFi only on native). Not needed for minor updates (client migrations handle those via OTA).

#### Counters

`counter_readings` in the extended data is [counter-readings.csv](https://github.com/TraderSamwise/jiten-data/blob/master/counter-readings.csv) of jiten-data. A change there reaches nobody by itself: `yarn build:counters` puts it into `assets/dictionary-extended.db`, from a clone of jiten-data beside this repo, and raises the version. Every app then downloads the extended data again (~117MB), so gather changes. Of two readings of a count the first is shown, so the order of the rows counts too.

Which counters go with a noun is in the dictionary instead, in `noun_counters` from version 33 on: the word page shows them, the usual one first, and a counter page the nouns, if there are at least three. It is [noun-counters.csv](../data/README.md#counters-of-nouns-noun-counterscsv), put in by the step of that version, and a change there needs a new one. The names of the counters come from the extended data, so without it neither section is there. Nor is it with an older dictionary, for which there is no migration, or with the small one, which the full one soon replaces.

Most descriptions in that file have a semicolon for every comma, and end after 80 characters. `mendDescription()` takes those from `assets/dictionary.db` as the counters are put in, so that file has to be there for it.

English in the counter search finds first the counters of the nouns that mean it (匹 for "cat", by 猫), and then those described with it, or with a word that begins so (頭, "cattle").

#### Names

A name of the search opens a page (`NameDetail.tsx`) with its kind and translation, the other readings of its kanji and how else people with this reading write it. Its address is the id of JMnedict, which stays the same in other versions of the data. The readings are in the order of `names.name_freq`, and the page says which one is the usual for people if it has three times as many as the next; more those counts [cannot tell](../data/README.md#what-the-counts-are-not). A name cannot be saved to a list: that would be a new kind of entry in the sync.

#### Building extended data

> **Always patch the existing DB** — never run a full rebuild unless you have no base DB to patch. See the principle below.

To add new data to the extended DB (e.g. a new table), patch the existing `assets/dictionary-extended.db` directly using `better-sqlite3`:

```bash
# Example: add a table and seed data into the existing extended DB
node -e "
const Database = require('better-sqlite3');
const db = new Database('assets/dictionary-extended.db');
db.exec('CREATE TABLE IF NOT EXISTS ...');
// insert data...
db.prepare('INSERT OR REPLACE INTO ext_meta (key, value) VALUES (?, ?)').run('version', '2');
db.close();
"
```

The extended DB has no client migration system — when `manifest.extended.version` exceeds the device's local version, the app re-downloads the entire file. After patching, run `yarn publish:dict` to upload.

> **WARNING**: `yarn build:extended` is **destructive** — it deletes the existing `assets/dictionary-extended.db` before rebuilding (`fs.unlinkSync`). If the build is interrupted, the file is gone. Since `yarn serve:dev` serves directly from `assets/`, this immediately breaks your local dev environment.

`yarn build:extended` regenerates the entire extended DB from scratch (WordNet + JMnedict download). This is slow and should only be used if you don't have a base DB to patch. If you need a clean base, pull it from the GitHub release first:

```bash
cd assets && gh release download v1 --repo TraderSamwise/jiten-data --pattern 'dictionary-extended.db'
```

#### Full rebuild from scratch (almost never needed)

```bash
yarn build:db      # the words and kanji from their sources: version 12
yarn migrate:dict  # the steps after 12: levels, the origins of kanji, and what else has come since
```

> **WARNING**: `yarn build:db` deletes `assets/dictionary.db` and makes it anew, and should not be run without explicit instruction. You almost certainly want `yarn migrate:dict` alone. Only use `build:db` if the database is corrupted beyond repair or you need to regenerate from an entirely new JMDict release. The script will prompt for confirmation (bypass with `--force`).

**It takes both commands.** What `build:db` writes has the number of the last step of `scripts/dict-migrations/` that it contains, `LAST_STEP_CONTAINED` in `scripts/build-dictionary.ts`, and `migrate:dict` goes on from there. Alone it has no level and no origin for a kanji. With both, a dictionary from the same sources is the migrated one in every table.

- **`migrate:dict` needs `dictionary-course.db`** in `assets/`, as step 28 compares it before it takes the course out of the dictionary. Take the published file: a build from scratch does not make one.
- **Time:** about 3 minutes for `build:db`. `migrate:dict` asks Wiktionary for 3,000 pages, about 13 minutes, and a minute once they are in `.cache/`. If it stops because some did not answer, [run it again](#word-origins).
- **The audio is optional and costs real money.** Only with `GOOGLE_TTS_API_KEY` set are all common words read aloud by the Google Cloud API. If any of them got none, without the key or after a failure of the service, a `dictionary-audio.db` that is there stays as it is, with its version, and `yarn tsx scripts/audio/patch-missing-audio.ts` adds what it lacks. If there is none, the file has what was made, and may be empty. `yarn publish:dict` refuses an empty one: take the published file.
  - Audio made again from a full `.cache/` is the same file, but gets a new version, and every app downloads it again. Keep the old `audioVersion` in the manifest then.
  - An empty or damaged file counts as one that is there, so a build with gaps does not replace it. Delete it first.
- **Words and kanji come from a named release** of jmdict-simplified, `JMDICT_RELEASE` in `scripts/lib/jmdict-release.ts`, which the published dictionary is from too. [data/README.md](../data/README.md#regenerating) says how to raise it. The strokes come from a named release of KanjiVG, `KANJIVG_RELEASE` in `scripts/kanji/build-kanji-tables.ts`. It is newer than the one of strokes file 4: a build changes 參, 悠 and 縱 and adds 橅, so that file needs version 5 when it is published.

#### Principle: always patch, never rebuild

> **Never run a full rebuild** of any database (`build:db`, `build:extended`) unless you literally have no base file to work with. Full rebuilds are slow, expensive (TTS audio costs real money), and unnecessary for incremental changes.
>
> The correct workflow is always: **patch the existing DB file** (via `yarn migrate:dict` for the main DB, or direct SQLite manipulation for extended/audio/strokes), then publish. If the local DB file is missing or corrupted, pull it from the GitHub release first and then patch — don't regenerate from scratch.

Both `yarn build:db` and `yarn migrate:dict` automatically rebuild `dictionary-mini.db` and update `dict-manifest.json` with current file sizes (full + mini + compressed).

#### Importing .jiten files on iOS Simulator

The simulator can't open `file://` URLs from the Mac filesystem. To make a `.jiten` file appear in the Files app under "On My iPhone":

```bash
# Find the simulator's local file storage
DEVICE_ID=$(xcrun simctl list devices booted -j | python3 -c "import sys,json; print(list(d['udid'] for devs in json.loads(sys.stdin.read())['devices'].values() for d in devs if d['state']=='Booted')[0])")

# Find the LocalStorage File Provider path
LOCAL_STORAGE=$(find "/Users/$(whoami)/Library/Developer/CoreSimulator/Devices/$DEVICE_ID/data/Containers/Shared/AppGroup" -maxdepth 2 -name "File Provider Storage" -path "*LocalStorage*" 2>/dev/null | head -1)

# If the above doesn't find it, search by metadata instead:
# for dir in ~/Library/Developer/CoreSimulator/Devices/$DEVICE_ID/data/Containers/Shared/AppGroup/*/; do
#   id=$(defaults read "$dir/.com.apple.mobile_container_manager.metadata.plist" MCMMetadataIdentifier 2>/dev/null)
#   [ "$id" = "group.com.apple.FileProvider.LocalStorage" ] && LOCAL_STORAGE="$dir/File Provider Storage" && break
# done

# Copy the file
cp /path/to/file.jiten "$LOCAL_STORAGE/"
```

You may need to kill and reopen the Files app on the simulator for the file to appear.
