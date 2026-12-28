import { AI_UNUSABLE, AiUnusableResponseError } from "./ai-errors";
import { requestAi, type AiAccess } from "./ai-request";

/** The server explains no more of a selection than this. */
export const MAX_EXPLAINED_CHARACTERS = 500;

export interface ReaderExplainRequest {
  selectedText: string;
  bookTitle?: string | null;
  surroundingText?: string | null;
}

export interface ReaderExplanationGrammarPoint {
  label: string;
  explanation: string;
}

export interface ReaderExplanationVocabularyItem {
  term: string;
  reading?: string;
  meaning: string;
  note?: string;
}

export interface ReaderSentenceExplanation {
  summary: string;
  translation: string;
  grammar: ReaderExplanationGrammarPoint[];
  vocabulary: ReaderExplanationVocabularyItem[];
  notes: string[];
}

export type ReaderSentenceExplanationState =
  | { status: "idle" }
  | { status: "loading"; selectedText: string }
  | { status: "ready"; selectedText: string; result: ReaderSentenceExplanation }
  | { status: "error"; selectedText: string; message: string };

export async function requestReaderSentenceExplanation({
  input,
  ...access
}: AiAccess & { input: ReaderExplainRequest }): Promise<ReaderSentenceExplanation> {
  const selectedText = input.selectedText.trim();
  if (!selectedText) {
    throw new Error("Select text to explain.");
  }

  const body = await requestAi(
    access,
    "Could not explain the selection. Try again in a moment.",
    (client, options) =>
      client.api.reader["explain-sentence"].$post(
        {
          json: {
            selectedText,
            bookTitle: input.bookTitle ?? undefined,
            surroundingText: input.surroundingText ?? undefined,
          },
        },
        options,
      ),
  );
  const { explanation } = body as { explanation?: unknown };
  if (!isReaderSentenceExplanation(explanation)) throw new AiUnusableResponseError(AI_UNUSABLE);
  return explanation;
}

export function isReaderSentenceExplanation(value: unknown): value is ReaderSentenceExplanation {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ReaderSentenceExplanation>;
  return (
    typeof candidate.summary === "string" &&
    typeof candidate.translation === "string" &&
    `${candidate.summary}${candidate.translation}`.trim() !== "" &&
    Array.isArray(candidate.grammar) &&
    candidate.grammar.every(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof (item as ReaderExplanationGrammarPoint).label === "string" &&
        typeof (item as ReaderExplanationGrammarPoint).explanation === "string",
    ) &&
    Array.isArray(candidate.vocabulary) &&
    candidate.vocabulary.every(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof (item as ReaderExplanationVocabularyItem).term === "string" &&
        typeof (item as ReaderExplanationVocabularyItem).meaning === "string",
    ) &&
    Array.isArray(candidate.notes) &&
    candidate.notes.every((note) => typeof note === "string")
  );
}
