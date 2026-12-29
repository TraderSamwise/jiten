import React from "react";

import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { SUPPORT_EMAIL, writeToSupport } from "@/lib/support";
import { cn } from "@/lib/utils";

/** Of the link, in which a Japanese character takes nine: mail apps can drop a very long one. */
const MAX_ABOUT_LENGTH = 1500;
const MAX_ANSWER_LENGTH = 4500;

/** As much of a text as fits into this length of a link, and all of it that a link can have. */
function fit(text: string, maxLength: number): string {
  let fitting = "";
  let length = 0;
  for (const char of text) {
    // Half a character, which `encodeURIComponent` refuses.
    if (/^[\uD800-\uDFFF]$/.test(char)) continue;
    length += encodeURIComponent(char).length;
    if (length > maxLength) return `${fitting}...`;
    fitting += char;
  }
  return fitting;
}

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
    const asked = fit(about, MAX_ABOUT_LENGTH);
    const answered = fit(linesOf(answer).join("\n"), MAX_ANSWER_LENGTH);
    void writeToSupport(
      "AI answer",
      `What is wrong with this answer?\n\n\n---\nAbout: ${asked}\n\n${answered}`,
    );
  }

  return (
    <Pressable onPress={report} hitSlop={8} className={cn("py-1 active:opacity-70", className)}>
      {/* With the address, as a browser does not tell when there is no mail app to open. */}
      <Text className="text-xs text-muted-foreground underline">
        Report this answer to {SUPPORT_EMAIL}
      </Text>
    </Pressable>
  );
}
