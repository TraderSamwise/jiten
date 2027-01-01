import React from "react";
import { Text } from "@/components/ui/text";

/** What is most often typed as in a textbook, and is not what an input method takes. */
export function RomajiHint() {
  return (
    <Text className="text-sm text-muted-foreground text-center mb-6">
      In romaji, コーヒー is ko-hi- and おんな is onnna.
    </Text>
  );
}
