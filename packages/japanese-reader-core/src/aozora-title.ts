import { HEADER_RULE } from "./aozora-parser";
import { readLine, textOf } from "./book-notation";

/** How many lines name a work: title, original title, subtitle, author, translator and editor. */
const MOST_LINES = 6;
const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;
/** Who did something other than write it, as in 菊池寛訳. */
const ROLE = /(?:訳|編|編集|校訂|校注|監修|解説)$/;

/** The lines that name the work, if the file surely has the form that Aozora gives its texts. */
function namingLines(text: string): string[] | null {
  const [head, legend, body] = text.split(HEADER_RULE, 3);
  if (body !== undefined && /記号について|：ルビ/.test(legend)) return head.trim().split(/\s*\n/);
  // A text with no notation has no legend, but Aozora's own line at its end.
  const isAozora = /^底本：[^]*^青空文庫作成ファイル：/m.test(text.slice(-3000));
  return isAozora
    ? text
        .trimStart()
        .split(/\n[ \t\u3000\r]*\n/, 1)[0]
        .split(/\s*\n/)
    : null;
}

/**
 * The title and the author that an Aozora text begins with. Null for any other text, and if its
 * first lines are not surely those.
 */
export function aozoraTitle(text: string): { title: string; author: string } | null {
  const lines = namingLines(text)?.map((line) => textOf(readLine(line, "aozora")).trim());
  if (!lines || lines.length < 2 || lines.length > MOST_LINES) return null;
  if (lines.some((line) => line === "" || line.length > 100)) return null;
  const [title, ...others] = lines;
  // The original title of a translation.
  const named = others.filter((line) => JAPANESE.test(line));
  while (named.length > 1 && ROLE.test(named[named.length - 1])) named.pop();
  const author = named.pop();
  if (!author) return null;
  // ハンス・クリスチャン・アンデルセン　Hans Christian Andersen
  return {
    title: [title, ...named].join(" "),
    author: author.replace(/\u3000[^\u3040-\u9fff]+$/, ""),
  };
}
