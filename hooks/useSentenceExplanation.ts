import { useCallback, useRef, useState } from "react";

import { env } from "@/lib/env";
import {
  requestReaderSentenceExplanation,
  type ReaderSentenceExplanation,
  type ReaderSentenceExplanationState,
} from "@/lib/reader-explain";

/**
 * Explains the selection in the reader. The quota is charged before the AI is asked, so
 * the last selection is asked about once, however often Explain is tapped, unless it failed.
 */
export function useSentenceExplanation({
  getToken,
  bookTitle,
}: {
  getToken: () => Promise<string | null>;
  bookTitle: string | null;
}) {
  const [explanation, setExplanation] = useState<ReaderSentenceExplanationState>({
    status: "idle",
  });
  const requestId = useRef(0);
  const asked = useRef<{ text: string; answer: Promise<ReaderSentenceExplanation> } | null>(null);

  async function explain(text: string) {
    const selectedText = text.trim();
    if (!selectedText) return;
    const id = ++requestId.current;
    setExplanation({ status: "loading", selectedText });

    if (asked.current?.text !== selectedText) {
      const answer = requestReaderSentenceExplanation({
        apiBaseUrl: env.API_BASE_URL,
        getToken,
        input: { selectedText, bookTitle },
      });
      asked.current = { text: selectedText, answer };
    }
    const { answer } = asked.current;
    try {
      const result = await answer;
      if (requestId.current === id) setExplanation({ status: "ready", selectedText, result });
    } catch (err) {
      if (asked.current?.answer === answer) asked.current = null;
      if (requestId.current !== id) return;
      const message = err instanceof Error ? err.message : "Could not explain the selection.";
      setExplanation({ status: "error", selectedText, message });
    }
  }

  const close = useCallback(() => {
    requestId.current += 1;
    setExplanation({ status: "idle" });
  }, []);

  return { explanation, explain, close };
}
