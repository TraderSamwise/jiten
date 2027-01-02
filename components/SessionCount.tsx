import React from "react";
import { View } from "react-native";
import { Text } from "@/components/ui/text";
import { countOf } from "@/lib/describe-count";
import type { SessionProgress } from "@/lib/session-progress";

const WORDS = { due: " due", new: " new", chosen: "", studied: " studied" };

/** "12 / 20 due · 3 / 10 new" at the top of a session, or "40 / 200 studied" of a list in order. */
export function SessionCount({ parts, isDueDone }: Pick<SessionProgress, "parts" | "isDueDone">) {
  const spoken = parts.map(({ kind, done, all }) =>
    kind === "studied"
      ? `${done} of ${countOf(all, "card")} studied`
      : `${done} of ${all}${WORDS[kind]} ${all === 1 ? "card" : "cards"} done`,
  );
  return (
    <View role="img" accessible accessibilityLabel={spoken.join(", ")} className="flex-1">
      <Text className="text-center text-sm text-muted-foreground">
        {parts.map(({ kind, done, all }, i) => (
          <React.Fragment key={kind}>
            {i > 0 && "\u00a0· "}
            <Text
              className={`text-sm ${isDueDone && kind !== "new" ? "font-medium text-success" : "text-muted-foreground"}`}
            >
              {/* A line breaks only between the two. */}
              {`${done} / ${all}${WORDS[kind]}`.replaceAll(" ", "\u00a0")}
            </Text>
          </React.Fragment>
        ))}
      </Text>
    </View>
  );
}
