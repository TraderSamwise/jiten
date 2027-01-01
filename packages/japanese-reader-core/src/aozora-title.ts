import { splitAtLegend } from "./aozora-parser";
import { readLine, textOf } from "./book-notation";

/** How many lines name a work: title, original title, subtitle, author, translator and editor. */
const MOST_LINES = 6;
const MOST_CHARACTERS = 100;
const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;
/** Who did something other than write it, as in 菊池寛訳. */
const ROLE = /(?:訳|譯|訳注|編|編集|校訂|校注|監修|解説)$/;
/** What looks like that and is a part of the title. */
const PART = /(?:^|\s)(?:(?:[前後中上下初続正本外]|続々|完結|番外|第.{1,3})編|現代語訳)$/;
/** No name has these, but a subtitle does, and what is said. */
const NO_NAME = /[―─—「」『』。、！？…]/;
/** As a paragraph begins, or a sentence ends. */
const IS_STORY = /^[\s「]|[。、！？」]$/;

/** The lines that name the work, if the file surely has the form that Aozora gives its texts. */
function namingLines(text: string): string[] | null {
  const head = splitAtLegend(text)?.head;
  if (head !== undefined) return head.trim().split("\n");
  // A text with no notation has no legend, but Aozora's own line at its end.
  if (!/^底本：[^]*^青空文庫作成ファイル：/m.test(text.slice(-3000))) return null;
  const lines = text
    .slice(0, MOST_LINES * MOST_CHARACTERS)
    .replace(/^[\r\n]+/, "")
    .split("\n");
  const end = lines.findIndex((line) => line.trim() === "");
  const first = lines.slice(0, end).map((line) => line.trimEnd());
  return end < 0 || first.some((line) => IS_STORY.test(line)) ? null : first;
}

/**
 * The title and the author that an Aozora text begins with. Null for any other text, and if its
 * first lines are not surely those.
 */
export function aozoraTitle(text: string): { title: string; author: string } | null {
  const lines = namingLines(text);
  if (!lines || lines.length < 2 || lines.length > MOST_LINES) return null;
  if (lines.some((line) => line.trim() === "" || line.length > MOST_CHARACTERS)) return null;
  const [title, ...others] = lines.map((line) => textOf(readLine(line, "aozora")).trim());
  // Without the original title of a translation.
  const named = others.filter(
    (line) => JAPANESE.test(line) && (!ROLE.test(line) || PART.test(line)),
  );
  const author = named.pop();
  if (!title || !author || NO_NAME.test(author) || PART.test(author)) return null;
  // ハンス・クリスチャン・アンデルセン　Hans Christian Andersen
  return {
    title: [title, ...named].join(" "),
    author: author.replace(/\u3000[^\u3040-\u9fff]+$/, ""),
  };
}
