import React from "react";
import { isKanji } from "@tradersamwise/jiten-reader-core";
import { Text } from "@/components/ui/text";
import { TextLink } from "@/components/ui/text-link";
import { japaneseLang } from "@/lib/japanese-lang";
import { useTabRouter } from "@/lib/navigation";

const CLASS = "text-4xl font-bold text-foreground";

/** The heading of a word, in which each kanji leads to its own page. */
export function KanjiLinks({ text, selectable }: { text: string; selectable?: boolean }) {
  const tabRouter = useTabRouter();
  return (
    <Text className={CLASS} selectable={selectable} {...japaneseLang(text)}>
      {[...text].map((ch, i) =>
        isKanji(ch) ? (
          <TextLink key={i} className={CLASS} onPress={() => tabRouter.pushKanji(ch)}>
            {ch}
          </TextLink>
        ) : (
          ch
        ),
      )}
    </Text>
  );
}
