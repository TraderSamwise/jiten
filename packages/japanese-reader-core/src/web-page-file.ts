import { replaceGaiji } from "./aozora-parser";
import { webPageToText } from "./html-text";

/** Before it only what can go in one way, or a long text that is no page would take for ever. */
const IS_PAGE = /^(?:\s|<\?xml[^>]*>|<!--(?:(?!-->)[^])*-->)*<(?:!doctype\s+html|html)\b/i;
/** In a page of Aozora's, the book without what is around it. */
const AOZORA_BOOK =
  /<div[^>]+class="main_text"[^>]*>([^]*?)<\/div>\s*<div[^>]+class="bibliographical_information"/;

/** The text of a file that is a web page, with its readings. Any other text as it is. */
export function webPageFileToText(file: string): string {
  if (!IS_PAGE.test(file)) return file;
  const book = AOZORA_BOOK.exec(file)?.[1];
  const page = book ?? file.replace(IS_PAGE, "<div").replace(/<head\b[^]*?<\/head\s*>/i, "");
  return webPageToText(replaceGaiji(page, (note) => `※${note}`));
}
