import { useWindowDimensions, Platform } from "react-native";

const WEB_MAX_WIDTH = 960;
/** An iPad mini held upright. A phone or a part of a split screen is narrower. */
const TABLET_WIDTH = 744;
/** What a book, a flashcard or the field of a game is not in: those take all the room there is. */
export const COLUMN_WIDTHS = {
  /** Dialogs, signing in, and the pages before and after a game */
  form: 500,
  /** Settings and statistics */
  page: 700,
  /** Words, kanji, search results, lists and the library */
  list: 800,
};

export function useContainerWidth() {
  const { width } = useWindowDimensions();
  return Platform.OS === "web" ? Math.min(width, WEB_MAX_WIDTH) : width;
}

export function useIsTablet() {
  return useWindowDimensions().width >= TABLET_WIDTH;
}

/**
 * The padding left and right that makes a column as wide as the window no wider than it can be
 * read. On what scrolls it belongs on the content, so that the margins scroll too.
 */
export function useSidePadding(column: keyof typeof COLUMN_WIDTHS, least = 16) {
  const width = useContainerWidth();
  return useIsTablet() ? Math.max(least, (width - COLUMN_WIDTHS[column]) / 2) : least;
}
