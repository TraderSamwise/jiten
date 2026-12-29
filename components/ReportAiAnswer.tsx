import React from "react";

import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { writeToSupport } from "@/lib/support";
import { cn } from "@/lib/utils";

/** Some mail apps drop a link that is much longer than this. */
const MAX_REPORTED_CHARACTERS = 1500;

/** Every text in an answer, in its order. */
const linesOf = (answer: unknown): string[] => {
  if (typeof answer === "string") return answer.trim() ? [answer] : [];
  return answer && typeof answer === "object" ? Object.values(answer).flatMap(linesOf) : [];
};

interface ReportAiAnswerProps {
  /** What the AI was asked about: the word or the sentence. */
  about: string;
  answer: unknown;
  className?: string;
}

/** Goes with every answer of the AI: a mail to us with the answer filled in. */
export function ReportAiAnswer({ about, answer, className }: ReportAiAnswerProps) {
  function report() {
    const text = [`About: ${about}`, "", ...linesOf(answer)].join("\n");
    void writeToSupport(
      "AI answer",
      `What is wrong with this answer?\n\n\n---\n${text.slice(0, MAX_REPORTED_CHARACTERS)}`,
    );
  }

  return (
    <Pressable onPress={report} hitSlop={8} className={cn("py-1 active:opacity-70", className)}>
      <Text className="text-xs text-muted-foreground underline">Report this answer</Text>
    </Pressable>
  );
}
