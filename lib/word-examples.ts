import { AI_UNUSABLE, AiUnusableResponseError } from "./ai-errors";
import { requestAi, type AiAccess } from "./ai-request";

export interface WordExampleSentencesRequest {
  word: string;
  reading?: string | null;
  glosses?: string[];
  partOfSpeech?: string[];
}

export interface WordExampleSentence {
  japanese: string;
  reading: string;
  english: string;
  note: string;
}

export interface WordExampleSentences {
  examples: WordExampleSentence[];
}

export async function requestWordExampleSentences({
  input,
  ...access
}: AiAccess & { input: WordExampleSentencesRequest }): Promise<WordExampleSentences> {
  const word = input.word.trim();
  if (!word) {
    throw new Error("Choose a word to generate examples.");
  }

  const body = await requestAi(
    access,
    "Could not generate example sentences. Try again in a moment.",
    (client, options) =>
      client.api.words["example-sentences"].$post(
        {
          json: {
            word,
            reading: input.reading ?? undefined,
            glosses: input.glosses ?? undefined,
            partOfSpeech: input.partOfSpeech ?? undefined,
          },
        },
        options,
      ),
  );
  const { result } = body as { result?: unknown };
  const usable = usableExamples(result);
  if (!usable) throw new AiUnusableResponseError(AI_UNUSABLE);
  return usable;
}

/** The examples that have a sentence, or null if there are none. */
export function usableExamples(value: unknown): WordExampleSentences | null {
  if (!isWordExampleSentences(value)) return null;
  const examples = value.examples.filter((item) => item.japanese.trim() !== "");
  return examples.length > 0 ? { examples } : null;
}

function isWordExampleSentences(value: unknown): value is WordExampleSentences {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<WordExampleSentences>;
  return (
    Array.isArray(candidate.examples) &&
    candidate.examples.every(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof (item as WordExampleSentence).japanese === "string" &&
        typeof (item as WordExampleSentence).reading === "string" &&
        typeof (item as WordExampleSentence).english === "string" &&
        typeof (item as WordExampleSentence).note === "string",
    )
  );
}
