/**
 * A text in the characters that most text is in: ﾊﾟﾝ is パン, ｔａｂｅｒｕ taberu and ３ 3.
 * Hermes on an iPhone leaves the mark of ﾊﾟ a character of its own in NFKC, and NFC joins them.
 * The server imports this too, so it imports nothing.
 */
export const inOneWidth = (text: string) => text.normalize("NFKC").normalize("NFC");
