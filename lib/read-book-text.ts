import { webPageFileToText } from "@tradersamwise/jiten-reader-core";
import { confirm } from "@/lib/confirm";
import { type decodeFile, endLines, isNoText, isUnusual, unusualPart } from "@/lib/decode-text";

/** The text of a book file, or null if the user does not find it readable. Throws if it is none. */
export async function readBookText({
  text,
  isGuess,
  unreadable,
}: ReturnType<typeof decodeFile>): Promise<string | null> {
  const content = endLines(webPageFileToText(text));
  if (!/[^\s\0-\x1f\u200b-\u200f\u2060\ufeff]/.test(content))
    throw new Error("There is no text in this file.");
  if (isNoText(content))
    throw new Error(
      "This is not a plain text file. Jiten can import .txt files, but no PDF, EPUB or Word files.",
    );

  if (isGuess && isUnusual(content, unreadable)) {
    const isRight = await confirm(
      "Can you read this?",
      `The file has this text:\n\n${unusualPart(content, unreadable)}\n\nIf these are the wrong letters, cancel, save the file as UTF-8 and import it again.`,
    );
    if (!isRight) return null;
  }
  return content;
}
