export const state = {
  currentPage: 1,
  totalPages: 1,
  // False until pagination has measured scrollWidth at least once. The 1/1
  // defaults above would otherwise read as "on the last page", and a scroll
  // reported before the first measure persists read_complete on the book.
  paginated: false,
  columnWidth: 0,
  lastTapNode: null as Node | null,
  lastTapOffset: 0,
  // Global, so that it still names the same character after a prepend or reload.
  lastTapCharOffset: 0,
  swipeHandled: false,
  suppressClick: false,
  dragMode: "idle" as "idle" | "undecided" | "swiping" | "selecting",

  // Where a selection by mouse or finger began and where it is. Global, as lastTapCharOffset. One that
  // begins on a word with a reading has all of it onward, and backward what is before the point.
  dragStart: null as { onward: number; backward: number } | null,
  dragEnd: null as number | null,

  // Highlight-scroll: extra shift when dragging near page edge
  shiftOffset: 0,
  lastShiftTime: 0,
  preShiftScroll: 0, // scrollLeft before highlight shift, as positive offset

  // DOM element refs — set during init
  contentEl: null as HTMLElement | null,
  pageEl: null as HTMLElement | null,
  pageNumEl: null as HTMLElement | null,
  btnNext: null as HTMLButtonElement | null,
  btnPrev: null as HTMLButtonElement | null,

  controlsH: 44,

  // Char-offset tracking for percentage display
  sliceId: 0, // which slice RN gave the page; every report about it says so
  sliceCharOffset: 0, // global char index of first char in WebView
  pieceStarts: [] as number[], // global char index where each piece of the loaded text begins
  miscountedSliceId: null as number | null, // the slice whose text has another length here than in RN
  loadedEndChar: 0, // global char index after the last char in WebView
  totalChars: 0, // total chars in book (for percentage)

  // Backward prepend tracking
  totalPrependWidth: 0, // accumulated width of all backward prepends (no spacer)
  prependedPages: 0, // total pages occupied by prepends + spacer

  // Global char offset from DB, preserved until user navigates to a new page.
  // Prevents drift: spacer/prepend shift column boundaries, but we save this
  // stable value instead of MFVC until the user explicitly moves.
  canonicalCharOffset: -1,

  // The place last reported, which is where the page is unless a turn is animating.
  reportedPlace: 0,

  // Pages turned on, less those turned back, since the document started or they were repeated.
  turnsSinceStart: 0,
  turnAwaited: null as "next" | "previous" | null, // pressed where the text behind is yet to come

  // Page animation setting
  pageAnimations: true,
};
