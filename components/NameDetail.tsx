import React from "react";
import { ScrollView, View } from "react-native";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import { KanjiLinks } from "@/components/KanjiLinks";
import { formatNameType } from "@/components/NameCard";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { getNamePage } from "@/db/name-search";
import { useFromExtendedData } from "@/hooks/useFromExtendedData";
import { useTabRouter } from "@/lib/navigation";
import { useSidePadding } from "@/lib/use-container-width";

const inPercent = (share: number) => (share < 0.01 ? "under 1%" : `${Math.round(share * 100)}%`);

export function NameDetail({ nameId }: { nameId: number }) {
  const side = useSidePadding("list");
  const tabRouter = useTabRouter();
  const { data: name, instead } = useFromExtendedData("name", nameId, getNamePage);
  if (instead) return instead;
  const { kanji, kana, share, readings, spellings } = name;
  const type = formatNameType(name.nameType);

  return (
    <ScrollView
      className="flex-1 bg-background"
      contentContainerStyle={{ paddingVertical: 16, paddingHorizontal: side }}
    >
      <View className="mb-4 items-center">
        <KanjiLinks text={kanji ?? kana} selectable />
        {kanji && (
          <Text selectable className="mt-1 text-lg text-muted-foreground">
            {kana}
          </Text>
        )}
        {type && <Badge className="mt-2" variant="secondary" label={type} />}
        {name.translation && (
          <Text selectable className="mt-2 text-center text-base text-foreground">
            {name.translation}
          </Text>
        )}
        {share !== null && readings.length > 0 && (
          <Text className="mt-2 text-center text-sm text-muted-foreground">
            {`Of the people in Wikidata who write their name ${kanji}, ${inPercent(share)} read it so.`}
          </Text>
        )}
      </View>

      {readings.length > 0 && (
        <Card className="mb-4">
          <CollapsibleSection
            collapsedHeight={240}
            header={
              <Text className="text-sm font-medium text-muted-foreground mb-2">
                Other readings of {kanji}
              </Text>
            }
          >
            {readings.map((other) => (
              <Pressable
                key={other.id}
                accessibilityRole="link"
                onPress={() => tabRouter.pushName(other.id)}
                className="flex-row items-center gap-3 py-2 border-b border-border/30 active:opacity-70"
              >
                <Text className="text-base text-foreground">{other.kana}</Text>
                <Text className="flex-1 text-xs text-muted-foreground">
                  {formatNameType(other.nameType)}
                </Text>
                {other.share !== null && (
                  <Text className="text-sm text-muted-foreground">{inPercent(other.share)}</Text>
                )}
              </Pressable>
            ))}
          </CollapsibleSection>
        </Card>
      )}

      {spellings.length > 0 && (
        <Card className="mb-4">
          <Text className="text-sm font-medium text-muted-foreground mb-2">
            {kanji ? `${kana} is also written` : `${kana} is written`}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {spellings.map((other) => (
              <Pressable
                key={other.id}
                accessibilityRole="link"
                onPress={() => tabRouter.pushName(other.id)}
                className="rounded-lg bg-secondary px-2.5 py-1.5 active:opacity-70"
              >
                <Text className="text-lg text-foreground">{other.kanji}</Text>
              </Pressable>
            ))}
          </View>
        </Card>
      )}
    </ScrollView>
  );
}
