import { htmlToText, rubyToNotation } from "@tradersamwise/jiten-reader-core";
import { Platform } from "react-native";
import { download, RefusedDownload } from "./download";

/**
 * Syosetu answers the server of the website with a 403 for every page of a novel,
 * though not for a search. The app on a phone asks Syosetu itself.
 */
export const NOVELS_REFUSED =
  "Syosetu does not let the website open its novels. You can open them in the Jiten app on your phone.";
/** Where that is known beforehand. In development the proxy runs on your own computer. */
export const areNovelsRefused = Platform.OS === "web" && !__DEV__;

export interface SyosetuNovel {
  ncode: string;
  title: string;
  writer: string;
  story: string;
  totalChapters: number;
  length: number;
  isComplete: boolean;
}

export interface SyosetuChapter {
  /** 0 for a story in one part, which has no chapters and is on the page of the novel. */
  number: number;
  title: string;
}

export interface SyosetuTocSection {
  volumeTitle: string | null;
  chapters: SyosetuChapter[];
}

async function downloadText(url: string, failure: string): Promise<string> {
  return new TextDecoder("utf-8").decode(await download(url, failure));
}

export async function searchNovels(query: string): Promise<SyosetuNovel[]> {
  const params = new URLSearchParams({
    word: query,
    out: "json",
    lim: "30",
    of: "t-n-w-s-ga-l-e",
  });

  const url = `https://api.syosetu.com/novelapi/api/?${params}`;
  const data = JSON.parse(await downloadText(url, "Syosetu API error"));

  // First element is the metadata (allcount), rest are novels
  if (!Array.isArray(data) || data.length < 2) return [];

  return data.slice(1).map((item: any) => ({
    ncode: (item.ncode ?? "").toLowerCase(),
    title: item.title ?? "",
    writer: item.writer ?? "",
    story: item.story ?? "",
    totalChapters: item.general_all_no ?? 0,
    length: item.length ?? 0,
    // The API says 1 for a novel that is still being written.
    isComplete: item.end === 0,
  }));
}

async function fetchPage(path: string, name: string): Promise<string> {
  const url = `https://ncode.syosetu.com/${path}`;
  const html = await downloadText(url, `Failed to fetch ${name}`).catch((err) => {
    const isRefused = err instanceof RefusedDownload && err.status === 403;
    throw isRefused && Platform.OS === "web" ? new Error(NOVELS_REFUSED) : err;
  });
  if (!/<\/html\s*>/i.test(html)) throw new Error("The download was cut off. Please try again.");
  return html;
}

// <div class="js-novel-text p-novel__text">, without a --preface or --afterword modifier
const NOVEL_TEXT = /<div\s+class="js-novel-text p-novel__text">([\s\S]*?)<\/div>/;

export async function fetchChapterText(ncode: string, chapter: number): Promise<string> {
  const path = chapter === 0 ? `${ncode}/` : `${ncode}/${chapter}/`;
  const html = await fetchPage(path, chapter === 0 ? "the text" : `chapter ${chapter}`);

  const match = html.match(NOVEL_TEXT);
  if (!match) return "";

  return htmlToText(rubyToNotation(match[1])).trim();
}

export async function fetchTableOfContents(ncode: string): Promise<SyosetuTocSection[]> {
  const sections: SyosetuTocSection[] = [];
  // A volume can go on over several pages, and only the first of them has its title.
  let currentSection: SyosetuTocSection | null = null;

  for (let page = 1; ; page++) {
    const path = page === 1 ? `${ncode}/` : `${ncode}/?p=${page}`;
    const html = await fetchPage(path, `ToC page ${page}`);

    // Parse chapter entries: volume titles and chapter links
    // Volume title: <div class="p-eplist__chapter-title">Title</div>
    // Chapter link: <a href="/ncode/123/" class="p-eplist__subtitle">Chapter Title</a>
    const entryPattern =
      /<div\s+class="p-eplist__chapter-title">([\s\S]*?)<\/div>|<a\s+href="\/[^/]+\/(\d+)\/"[^>]*class="p-eplist__subtitle"[^>]*>([\s\S]*?)<\/a>/g;

    let match: RegExpExecArray | null;
    let foundEntries = false;

    while ((match = entryPattern.exec(html)) !== null) {
      foundEntries = true;
      if (match[1] !== undefined) {
        // Volume title
        currentSection = { volumeTitle: htmlToText(match[1]).trim(), chapters: [] };
        sections.push(currentSection);
      } else if (match[2] !== undefined && match[3] !== undefined) {
        // Chapter link
        if (!currentSection) {
          currentSection = { volumeTitle: null, chapters: [] };
          sections.push(currentSection);
        }
        const title = htmlToText(match[3]).trim();
        currentSection.chapters.push({ number: parseInt(match[2], 10), title });
      }
    }

    if (!foundEntries) {
      if (page === 1 && NOVEL_TEXT.test(html)) {
        const title = html.match(/<h1\s+class="p-novel__title[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "";
        return [{ volumeTitle: null, chapters: [{ number: 0, title: htmlToText(title).trim() }] }];
      }
      throw new Error("The page that was downloaded does not have a list of chapters.");
    }

    if (!html.includes(`?p=${page + 1}`)) return sections;
  }
}
