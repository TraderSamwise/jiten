import { htmlToText } from "@tradersamwise/jiten-reader-core";
import { unzipSync } from "fflate";
import { decodeText } from "./decode-text";
import { download } from "./download";
import { searchKey, searchWords } from "./search-key";

const CATALOG_ZIP_URL = "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip";

export interface AozoraBook {
  bookId: number;
  title: string;
  /** Everyone who had a hand in it, whoever wrote it first. */
  authors: { lastName: string; firstName: string }[];
  xhtmlUrl: string | null;
}

interface CatalogEntry {
  book: AozoraBook;
  title: string;
  /** The title without its subtitle, which can be the number of a volume. */
  mainTitle: string;
  people: string[];
}

/** Every book, with its titles and people as `searchKey()` gives them. */
let catalog: Promise<CatalogEntry[]> | null = null;

function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let current: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      current.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && i + 1 < text.length && text[i + 1] === "\n") i++;
      current.push(field);
      field = "";
      if (current.length > 1) rows.push(current);
      current = [];
    } else {
      field += ch;
    }
  }
  if (field || current.length > 0) {
    current.push(field);
    if (current.length > 1) rows.push(current);
  }
  return rows;
}

/** One download, however many searches wait for it. A failed one is not kept. */
function loadCatalog(): Promise<CatalogEntry[]> {
  catalog ??= downloadCatalog().catch((err) => {
    catalog = null;
    throw err;
  });
  return catalog;
}

async function downloadCatalog(): Promise<CatalogEntry[]> {
  const buf = await download(CATALOG_ZIP_URL, "Failed to download Aozora catalog");
  const unzipped = unzipSync(buf);

  // Find the CSV file in the zip
  const csvFileName = Object.keys(unzipped).find((name) => name.endsWith(".csv"));
  if (!csvFileName) throw new Error("No CSV file found in catalog zip");

  const csvText = new TextDecoder("utf-8").decode(unzipped[csvFileName]);
  const rows = parseCSV(csvText);

  // Skip header row
  const dataRows = rows.slice(1);

  // A book has a row for each person: its author, and a translator or an editor.
  const books = new Map<number, AozoraBook>();
  const mainTitles = new Map<number, string>();
  const authored = new Set<number>();
  for (const cols of dataRows) {
    const bookId = parseInt(cols[0], 10);
    if (isNaN(bookId)) continue;

    let book = books.get(bookId);
    if (!book) {
      // Hundreds of books in one series have the same title and author.
      const title = [cols[1], cols[4]].filter(Boolean).join("　");
      book = { bookId, title, authors: [], xhtmlUrl: cols[50]?.trim() || null };
      books.set(bookId, book);
      mainTitles.set(bookId, cols[1]);
    }
    const person = { lastName: cols[15] ?? "", firstName: cols[16] ?? "" };
    if (cols[23] === "著者" && !authored.has(bookId)) {
      authored.add(bookId);
      book.authors.unshift(person);
    } else {
      book.authors.push(person);
    }
  }

  return [...books.values()].map((book) => ({
    book,
    title: searchKey(book.title),
    mainTitle: searchKey(mainTitles.get(book.bookId)!),
    people: book.authors.map((a) => searchKey(a.lastName + a.firstName)),
  }));
}

/**
 * All books that have each word of the query in their title or in the name of one of
 * their people. First those with nothing else in the title, then those with only a
 * subtitle besides, then those whose title begins with a word.
 */
export async function searchBooks(query: string): Promise<AozoraBook[]> {
  const entries = await loadCatalog();
  const words = searchWords(query);
  if (words.length === 0) return [];
  const isWhole = (title: string) =>
    words.reduce((rest, word) => rest.replace(word, ""), title) === "";
  const ranked: AozoraBook[][] = [[], [], [], []];

  for (const { book, title, mainTitle, people } of entries) {
    const matches = (word: string) =>
      title.includes(word) || people.some((name) => name.includes(word));
    if (!words.every(matches)) continue;
    const begins = words.some((word) => title.startsWith(word));
    ranked[isWhole(title) ? 0 : isWhole(mainTitle) ? 1 : begins ? 2 : 3].push(book);
  }

  return ranked.flat();
}

/** Pages that Aozora's own converter made, which is all but some hundred. */
const CONVERTED_PAGE = /^https:\/\/www\.aozora\.gr\.jp\/cards\/\d+\/files\/\d+_\d+\.html$/;

/** The book in a page, without what is around it. Throws if the page does not hold all of one. */
export async function fetchBookContent(xhtmlUrl: string): Promise<string> {
  // Most pages are Shift_JIS, but books kept on other sites are often UTF-8.
  const html = decodeText(await download(xhtmlUrl, "Failed to download book"));

  // Extract <div class="main_text"> content
  const mainTextMatch = html.match(
    /<div[^>]+class="main_text"[^>]*>([\s\S]*?)<\/div>\s*<div[^>]+class="bibliographical_information"/,
  );
  if (mainTextMatch) return withText(mainTextMatch[1]);

  if (!/<\/(?:body|html)\s*>/i.test(html)) {
    throw new Error("The download was cut off. Please try again.");
  }
  // Comments and scripts are not text, wherever the page has them.
  const page = html.replace(
    /<!--[\s\S]*?-->|<(script|style|noscript|head)\b[\s\S]*?<\/\1\s*>/gi,
    "",
  );
  // A whole page with no colophon to say where the text ends.
  const toEnd = page.match(
    /<div[^>]+class="main_text"[^>]*>([\s\S]*?)(?:<div[^>]+(?:class="notation_notes"|id="card")|<\/body\s*>)/i,
  );
  if (toEnd) return withText(toEnd[1]);
  if (CONVERTED_PAGE.test(xhtmlUrl)) throw new Error(NO_BOOK);

  // Pages from before the converter, and those on other sites, are laid out by hand.
  return withText(page.match(/<body\b[^>]*>([\s\S]*)<\/body\s*>/i)?.[1] ?? page);
}

const NO_BOOK = "The page that was downloaded does not have the text of this book.";

function withText(content: string): string {
  if (!htmlToText(content).trim()) throw new Error(NO_BOOK);
  return content.trim();
}

export function getAuthorName(book: AozoraBook): string {
  if (book.authors.length === 0) return "";
  const a = book.authors[0];
  return `${a.lastName} ${a.firstName}`.trim();
}
