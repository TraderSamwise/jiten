import React from "react";
import { Text } from "@/components/ui/text";
import { TextLink } from "@/components/ui/text-link";
import { japaneseLang } from "@/lib/japanese-lang";
import { useTabRouter } from "@/lib/navigation";

function isKanji(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

const CLASS = "text-4xl font-bold text-foreground";

/** The heading of a word, in which each kanji leads to its own page. */
export function KanjiLinks({ text }: { text: string }) {
  const tabRouter = useTabRouter();
  return (
    <Text className={CLASS} {...japaneseLang(text)}>
      {[...text].map((ch, i) =>
        isKanji(ch.codePointAt(0)!) ? (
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
