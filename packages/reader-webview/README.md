# @tradersamwise/jiten-reader-webview

Low-level WebView runtime for Jiten's vertical Japanese ebook reader.

This package ships the JavaScript and CSS that run inside a React Native WebView
or a web iframe. It owns pagination, gestures, text hit testing, highlighting,
bookmark paint state, and the JSON bridge protocol. It does not own React Native
screen UI, dictionary data, book storage, lookup, furigana resolution, sync, or
auth.

License: AGPL-3.0-only. See `LICENSE` and `NOTICE.md`.

## Runtime Model

The package builds `src/index.ts` into a single embedded runtime bundle exported
from `@tradersamwise/jiten-reader-webview/bundle`.

Developer documentation for the ebook reader's WebView rendering system. The reader displays Japanese vertical text with JS-driven pagination, virtualized content loading, and character-level position tracking.

## Layout Model

The reader uses `writing-mode: vertical-rl` — text flows top-to-bottom within columns, columns flow right-to-left. Pagination is done by setting `overflow: hidden` on `#page` and controlling `scrollLeft` to show one column-width of content at a time.

```
┌──────────────────────────────┐
│  #content (padding: 16px)    │
│  ┌────────────────────────┐  │
│  │  #page (width: colW)   │  │
│  │  overflow: hidden      │  │
│  │                        │  │
│  │  ┌──┬──┬──┬──┬──┬──┐  │  │
│  │  │c6│c5│c4│c3│c2│c1│  │  │  ← columns (right-to-left)
│  │  │  │  │  │  │  │  │  │  │
│  │  │  │  │  │  │  │  │  │  │  ← text flows top-to-bottom
│  │  └──┴──┴──┴──┴──┴──┘  │  │
│  └────────────────────────┘  │
│  [◂ prev]   47.3%  [next ▸]  │  ← #page-controls (44px)
└──────────────────────────────┘
```

- **Column width**: `Math.floor(contentWidth / lineWidth) * lineWidth` where `lineWidth = fontSize * 1.5`. Snapped to whole lines so page boundaries never cut through text.
- **Page navigation**: `scrollLeft = -((page - 1) * columnWidth)`. Negative because vertical-rl content overflows leftward.
- **Begin padding**: `#begin-spacer` puts the line a book is opened at on the page grid. A place can be on any line, and without it the last page that can be scrolled to would lie off the pages being turned, so the turn to it would be short.
- **End padding**: `#end-spacer` fills the last page, so that it can be scrolled to. The lines end where it starts. `scrollWidth` does not say where that is, because `.furigana-active p` is moved past the last line by a transform, and the padding lies under that.
- **Scroll position**: only the script moves it. `overflow-anchor: none` keeps the browser from making up a second time for what is put in front of the page.
- **No CSS columns**: This is NOT a CSS multi-column layout. It's a single block of vertical-rl content with horizontal overflow, paginated by JS-controlled scroll position.

## Content Virtualization

The reader doesn't load the full book into the WebView. Instead, it loads a slice of content centered around the reading position and prefetches forward/backward as the user navigates.

**On load**: RN calculates a content slice:

```
startChar = max(0, charOffset - charsPerPage * 10)
budget = (charOffset - startChar) + charsPerPage * 3
slice = sliceContent(model, startChar, budget)
```

The slice may start earlier and end later, at `slice.charOffset` and `slice.endChar`: a cut inside an indent or a ruby group would make the page count other characters than the model. A cut inside a paragraph would show it as two, so a paragraph of up to 3,000 characters is taken in whole, and a longer one is always cut at the same ends of sentences, counted from its start. Markup is cut only where a line of it ends, and nothing of the cut shows: text of a slice goes on in the same block. Those two are the positions given to the WebView.

**Forward prefetch**: When `pageRendered` reports fewer than five `pagesAhead`, or a `lastCharOffset` at the end of loaded content, RN sends `setNextContent` which calls `replaceOffscreenContent()` — replacing already-read content to the right with new content to the left. Only one piece is rendered at a time, as a late second one would cut off what came since. If it cannot be rendered, `onPartFailed` tells the app once, and the next press asks for it again. A press at the edge of what is loaded waits for the text behind it, in both directions: once that is there, the page turns once, and where it was not full only as far as the text that is new, so that nothing is passed over.

**Backward prefetch**: When the user navigates to early pages, RN sends `setPrevContent` which calls `prependBackSlice()` — prepending earlier content to the right side of `#page` and adjusting the spacer/scroll to keep the current page stable. The first page of a book is the one that nothing shows before: a blank line, as Aozora's books begin with, is no page of its own. It names the place that the content goes before (`endChar`), and the page takes none that would leave a gap.

**Letting go**: 40 pages on, the page takes away what was read, but for the last 20 pages or more, and sends `frontLetGo` with the place where it begins now.

### Slice char offset tracking

`state.sliceCharOffset` tracks the global char index of the first character in the WebView. When content is prepended, this decreases. The global position of any local char index is `sliceCharOffset + localIndex`.

### What a report refers to

A report can cross on the bridge with a message that changes what it describes, so:

- `reloadContent` gives the page a new `sliceId`, and `ready`, `scroll`, `pageRendered`, `backPrefetchDone` and `frontLetGo` send back the one the page holds. RN ignores a report about a slice it has replaced.
- Positions on the bridge are global, because a prepend moves local ones within the same slice.
- `reloadContent` for a repaint sets `keepPlace`. The page then stays where it is if the new slice holds that place, because RN has yet to hear of a turn that is animating or on its way. Anything else goes to `targetLocalChar`.
- `reloadContent` sets `repeatTurns` when RN has not listened to the page so far: a page that iOS ended starts again at the place the book was opened at, and RN then sends it where the reader is. Pages turned until that arrives are turned again from there. A jump does not ask for it.
- `scroll` says where its loaded content ends (`loadedEndChar`), because a forward prefetch moves the end after the page last looked.
- `isLastPage` means nothing after what is shown. It is measured, because a page opened at a place is off the page grid and the page number can round up to the last one early.
- A book that ships its own ruby is sent as its own markup, in slices like any other. `placeWalker()` counts that as the model does: all but the readings, so `<rp>` text and line endings too. A tap and a drag give the place of a character by it (`placeOfChar()`), and not its number in the text that shows.

## Text Walker

`textWalker()` in `text.ts` creates a `TreeWalker` that visits text nodes while **skipping `<rt>` and `<rp>` elements** (ruby annotations / furigana, and the brackets a browser without ruby would show). It is the text the reader sees: what a tap looks up, and what is selected and highlighted.

`placeWalker()` skips only `<rt>`. It is what a place in the book counts, and `pagination.ts` uses nothing else. The two differ only in a book that ships its own ruby: Aozora hides two `<rp>` brackets around every reading, and every place saved so far counted them. So whatever takes a reading away or replaces it (`stripRubyTags`, `applyFuriganaPinsToSourceRuby`) leaves the `<rp>` text where it was, and a saved place means the same text with furigana on, off or pinned.

All char-offset functions use `state.pageEl` as the walker root (not `contentEl`). This was a significant bug fix — whitespace text nodes between `#content` and `#page` in the HTML caused char count mismatches between functions using different roots.

### Key functions (text.ts)

| Function                                   | Purpose                                |
| ------------------------------------------ | -------------------------------------- |
| `absoluteToNodeOffset(n)`                  | Resolve char index → DOM node + offset |
| `absoluteToChar(n)`                        | The character at a char index          |
| `nodeOffsetToAbsolute(node, offset)`       | DOM position → char index              |
| `getTextFromPosition(node, offset, max)`   | Extract text forward from position     |
| `getTextBeforePosition(node, offset, max)` | Extract text backward from position    |
| `getSelectedText(start, end)`              | A drag's text and what is around it    |
| `placeToNodeOffset(n)`                     | Resolve a place → DOM node + offset    |
| `placeToChar(n)`                           | The character at a place               |
| `countPlaces()`                            | How long the loaded text is, in places |

Those that extract text put a line break where the page starts a new line, which is no
character of the page and not counted in `max`.

## Character Measurement

### measureFirstVisibleChar (MFVC)

Walks all text nodes via `placeWalker`, measures each character's bounding rect, and returns the index of the first char whose horizontal center falls within `pageEl`'s viewport bounds. Used to determine the reading position on the current page.

**Important**: Uses `pageEl.getBoundingClientRect()` for viewport bounds, NOT `contentEl`. The 16px padding on `contentEl` extends beyond `pageEl`, and using `contentEl` bounds would pick up characters from adjacent clipped columns.

### measureLastVisibleChar (MLVC)

Same approach but returns the last visible char. Used to report reading progress for forward prefetch triggering.

### findRenderedChar

Some characters (Japanese brackets `「」`, whitespace, certain punctuation) have **zero-size bounding rects** when measured at `scrollLeft=0` but render fine at their actual scroll position. `findRenderedChar(absOffset)` scans forward then backward (up to 50 chars) to find the nearest character with a non-zero bounding rect. Used as a proxy during alignment.

## Alignment (alignToTargetChar)

When the reader opens, or after a font change, resize or reload, a specific character has to be in the rightmost visible column.

1. Measure how far its line is into the content (`intoContent`, a multiple of the line width).
2. `padBeginToGrid(intoContent)` pads the beginning by the least that makes that line start a page, and the end is padded to match.
3. Scroll there. The offset is a multiple of `columnWidth`, and stays one with every page turned.

A character with no box is stood in for by the nearest one that has one (`findRenderedChar`).

## Canonical Char Offset

`state.canonicalCharOffset` stores the global char position from the DB, preserved until the user navigates to a different page. This prevents position drift:

- The place asked for need not be the first character of its line, which is what MFVC finds.
- `reportScroll()` uses `canonicalCharOffset` (if set) instead of re-measuring MFVC.
- Cleared (`-1`) when the user explicitly navigates (next/prev page, page jump).

## Backward Prepend Math

When earlier content is prepended to `#page`, the padding at the beginning is worked out again, so that pages start on the same lines as before:

```
beginPad' = (beginPad - newContentWidth) mod columnWidth
scroll' = scroll + newContentWidth + beginPad' - beginPad   (moves by whole pages)
```

`sliceCharOffset` decreases by the prepended char count to keep global positions correct.

## CSS Quirks

### text-indent in vertical-rl

CSS `text-indent: 1em` is **not used**. WebKit re-applies `text-indent` at every column break in vertical-rl overflow pagination, not just the actual first line of each `<p>`. This caused every page to appear indented even mid-paragraph. Instead, paragraph indentation comes from the source text's native full-width space characters (`　`), which is the standard Japanese typographic convention.

### Block boundaries are column boundaries

Each line of Aozora source text becomes its own `<p>` element. In vertical-rl, block element boundaries are always column boundaries — a `<p>` always starts at the top of a new column regardless of font size. This means:

- Font size changes preserve the first visible character's position when it's a `<p>` start (which is the common case for Japanese text with many short dialog lines).
- For long paragraphs spanning multiple columns, the column-top shifts by a few characters on resize, but `alignToTargetChar` handles this.

### HTML whitespace matters

The HTML template must have **no whitespace** between `#content` and `#page`:

```html
<!-- CORRECT -->
<div id="content"><div id="page"></div></div>

<!-- WRONG — creates text nodes that corrupt char counting -->
<div id="content">
  <div id="page"></div>
</div>
```

Whitespace text nodes between these elements are visited by `textWalker` and counted as characters, causing offset mismatches between `absoluteToNodeOffset` (which walks from `pageEl`) and the text content.

## Font Size Changes

On `setFontSize` message from RN:

1. `holdPlace()`: make the place last reported canonical, or if a page turn is still animating, finish it and measure where it went
2. Apply new font size to `#content`
3. On the next frame, re-paginate (new column width) and align to the canonical char

A resize and a reload go the same way. Several in one frame are laid out once, at the canonical char as it is by then. A page turned before that frame lays the page out first, so it is never measured in the layout before.

## File Map

| File                | Purpose                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `reader.css`        | Styles with template variables (`__BG__`, `__FG__`, etc.)                                     |
| `src/index.ts`      | Init: DOM refs, event listeners, initial pagination + alignment                               |
| `src/state.ts`      | Shared mutable state object                                                                   |
| `src/pagination.ts` | Paginate, align, measure, navigate, prepend/replace content                                   |
| `src/text.ts`       | TreeWalker, char offset resolution, text extraction                                           |
| `src/bridge.ts`     | WebView ↔ RN message handler                                                                  |
| `src/drag.ts`       | The selection that a mouse or a finger makes, which stays with its characters as text arrives |
| `src/highlight.ts`  | Word highlight (CSS Custom Highlight API with span fallback)                                  |
| `src/japanese.ts`   | Character classification, word boundary heuristics                                            |
| `src/touch.ts`      | Touch/swipe gesture handling                                                                  |
| `src/mouse.ts`      | Mouse drag-select (web)                                                                       |
| `build.ts`          | esbuild script → `bundle.ts`                                                                  |
| `bundle.ts`         | Built JS + CSS strings, imported by `reader-html.ts`                                          |

### RN-side files

| File                                                 | Purpose                                           |
| ---------------------------------------------------- | ------------------------------------------------- |
| `lib/reader-html.ts`                                 | Generates the full HTML document with config      |
| `lib/reader-model.ts`                                | App-side content parsing, char counting, slicing  |
| `packages/japanese-reader-core/src/aozora-parser.ts` | Aozora Bunko markup → HTML conversion             |
| `app/(tabs)/reader/[bookId].tsx`                     | Reader screen: WebView management, prefetch logic |
