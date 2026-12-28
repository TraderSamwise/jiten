import { AI_UNUSABLE, AiUnusableResponseError } from "./ai-errors";
import { requestAi, type AiAccess } from "./ai-request";

export interface KanjiMnemonicRequest {
  kanji: string;
  keyword: string;
  primitives: string[];
}

// Server-side response guard, shared with the Hono route (server/routes/kanjiMnemonic).
export function isKanjiMnemonicStory(value: unknown): value is { story: string } {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { story?: unknown }).story === "string" &&
    (value as { story: string }).story.trim() !== ""
  );
}

// Ask the server to draft an RTK-style mnemonic story from a kanji's keyword and
// primitives. Mirrors the reader sentence-explain client: typed RPC call, Bearer
// auth, and a validated string back. Throws on missing config / auth / malformed
// response.
export async function requestKanjiMnemonic({
  input,
  ...access
}: AiAccess & { input: KanjiMnemonicRequest }): Promise<string> {
  if (!input.kanji || !input.keyword) {
    throw new Error("Missing kanji or keyword.");
  }

  const body = await requestAi(
    access,
    "Could not generate a story. Try again in a moment.",
    (client, options) =>
      client.api.kanji.mnemonic.$post(
        { json: { kanji: input.kanji, keyword: input.keyword, primitives: input.primitives } },
        options,
      ),
  );
  if (!isKanjiMnemonicStory(body)) throw new AiUnusableResponseError(AI_UNUSABLE);
  return body.story;
}
