import { z } from "zod";

import { MAX_EXPLAINED_CHARACTERS } from "./reader-explain";

// Shared request contract for the API. Lives in lib/ (not a packages/* workspace)
// so both the RN client and the server bundle it via the same proven relative
// imports — server/routes already import lib/ modules into the Vercel function.
// The zod schemas trim, then HARD TRUNCATE to a cap (not reject), matching the
// old api/_shared/request helpers (trimOptional/trimStringArray).

// Required string: empty (after trim) fails with `message`; otherwise trimmed
// and truncated to `max`. Not `.optional()` — the field is required, so the RPC
// client types (hc<AppType>) also require it rather than only failing at runtime.
export const reqTrimmed = (max: number, message: string) =>
  z
    .string()
    .transform((s) => s.trim().slice(0, max))
    .refine((s) => s.length > 0, { message });

// Optional string: undefined when missing/empty, else trimmed + truncated.
export const optTrimmed = (max: number) =>
  z
    .string()
    .optional()
    .transform((s) => {
      const t = (s ?? "").trim().slice(0, max);
      return t.length ? t : undefined;
    });

// Far above what the app sends for one word: a longer array is refused, not truncated.
export const MAX_ARRAY_ITEMS = 500;

// Zod 3 looks at every item, and notes each bad one, even when `.max()` has already failed.
// So the length is checked first, and the items only if it fits.
const sizedArray = <T extends z.ZodTypeAny>(
  item: T,
  { min = 0, max, tooFew }: { min?: number; max: number; tooFew?: string },
) => (z.array(z.any()).min(min, tooFew).max(max) as z.ZodType<z.input<T>[]>).pipe(z.array(item));

// Optional string array: trim each, drop empties, cap item count + item length.
export const trimmedArray = (maxItems: number, maxLen: number) =>
  sizedArray(z.string(), { max: MAX_ARRAY_ITEMS })
    .optional()
    .transform((a) =>
      (a ?? [])
        .map((s) => s.trim().slice(0, maxLen))
        .filter(Boolean)
        .slice(0, maxItems),
    );

export const readerExplainRequestSchema = z.object({
  selectedText: reqTrimmed(MAX_EXPLAINED_CHARACTERS, "selectedText is required"),
  bookTitle: optTrimmed(160),
  surroundingText: optTrimmed(1200),
});

export const wordsExampleRequestSchema = z.object({
  word: reqTrimmed(80, "word is required"),
  reading: optTrimmed(80),
  glosses: trimmedArray(6, 120),
  partOfSpeech: trimmedArray(8, 60),
});

// Batched: one call covers several words so a game round isn't a request per word.
export const wordsContextRequestSchema = z.object({
  words: sizedArray(
    z.object({
      word: reqTrimmed(80, "word is required"),
      reading: optTrimmed(80),
      glosses: trimmedArray(6, 120),
      partOfSpeech: trimmedArray(8, 60),
      jlptLevel: z.number().int().min(1).max(5).optional(),
    }),
    { min: 1, max: 5, tooFew: "words is required" },
  ),
  sentencesPerWord: z.number().int().min(1).max(3).default(2),
});

// Batched like the context sentences, but each word also carries the pool its
// three distractors must be drawn from, so the batch is smaller.
export const wordsFillBlankRequestSchema = z.object({
  words: sizedArray(
    z.object({
      word: reqTrimmed(80, "word is required"),
      reading: optTrimmed(80),
      glosses: trimmedArray(4, 120),
      partOfSpeech: trimmedArray(4, 60),
      jlptLevel: z.number().int().min(1).max(5).optional(),
      candidates: sizedArray(
        z.object({
          word: reqTrimmed(80, "candidate word is required"),
          reading: optTrimmed(80),
          glosses: trimmedArray(2, 120),
        }),
        { min: 3, max: 10, tooFew: "at least three candidates are required" },
      ),
    }),
    { min: 1, max: 4, tooFew: "words is required" },
  ),
});

export const kanjiMnemonicRequestSchema = z.object({
  kanji: reqTrimmed(8, "kanji is required"),
  keyword: reqTrimmed(120, "keyword is required"),
  primitives: trimmedArray(12, 120),
});
