import React from "react";
import { Text } from "@/components/ui/text";

/** The two spellings that differ from the romaji of a textbook: an input method wants them so. */
export function RomajiHint() {
  return (
    <Text className="text-sm text-muted-foreground text-center mb-6">
      In romaji, コーヒー is ko-hi- and おんな is onnna.
    </Text>
  );
}
