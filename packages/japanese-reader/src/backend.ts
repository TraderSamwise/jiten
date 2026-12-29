export interface ReaderSqlDb {
  getAllAsync<T = unknown>(sql: string, params?: any): Promise<T[]>;
  getFirstAsync<T = unknown>(sql: string, params?: any): Promise<T | null>;
  runAsync?(sql: string, params?: any): Promise<unknown>;
}

export interface ReaderBookSource {
  loadBook(bookId: string): Promise<import("./types").ReaderBookRecord | null>;
  /** What is left out keeps its stored value. */
  saveProgress(input: {
    bookId: string;
    charOffset?: number;
    totalChars?: number;
    readComplete?: boolean;
    /**
     * Only worked out on opening: the place counted anew, or that the end is on the page it is
     * on. Nobody read on, so it is no edit that may win over a place read on another device.
     */
    isDerived?: boolean;
  }): Promise<void>;
  savePreferences?(input: { bookId: string; fontSize?: number }): Promise<void>;
  markOpened?(bookId: string): Promise<void>;
}

export interface JapaneseReaderBackend {
  dictDb?: ReaderSqlDb | null;
  /**
   * Compared by identity: a different object means different data, and the open
   * page is resolved again. Pass the same one for as long as the file is the same.
   */
  extendedDb?: ReaderSqlDb | null;
  bookmarks?: import("./types").ReaderBookmarkMembership;
  furiganaPins?: import("./types").ReaderFuriganaPins;
}
