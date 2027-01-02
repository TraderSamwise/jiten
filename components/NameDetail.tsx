import React from "react";
import { ScrollView, View } from "react-native";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import { KanjiLinks } from "@/components/KanjiLinks";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { getNamePage } from "@/db/name-search";
import { useFromExtendedData } from "@/hooks/useFromExtendedData";
import { useTabRouter } from "@/lib/navigation";
import { formatNameTypes } from "@/lib/sense-tags";
import { useSidePadding } from "@/lib/use-container-width";

const HEADING = "text-sm font-medium text-muted-foreground";

export function NameDetail({ nameId }: { nameId: number }) {
  const side = useSidePadding("list");
  const tabRouter = useTabRouter();
  const { data, instead } = useFromExtendedData("name", nameId, getNamePage);
  if (instead) return instead;
  const { name, readings, usual, spellings } = data;
  const { kanji, kana } = name;
  const type = formatNameTypes(name.nameType);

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
        {usual && (
          <Text className="mt-2 text-center text-sm text-muted-foreground">
            {usual.kana === kana ? (
              "The usual reading as a person's name."
            ) : (
              <>
                As a person&apos;s name usually read{" "}
                <Text className="text-sm text-muted-foreground">{usual.kana}</Text>.
              </>
            )}
          </Text>
        )}
      </View>

      {readings.length > 0 && (
        <Card className="mb-4">
          <CollapsibleSection
            collapsedHeight={240}
            header={
              <Text className={`${HEADING} mb-2`}>
                Other readings of <Text className={HEADING}>{kanji}</Text>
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
                  {formatNameTypes(other.nameType)}
                </Text>
              </Pressable>
            ))}
          </CollapsibleSection>
        </Card>
      )}

      {spellings.length > 0 && (
        <Card className="mb-4">
          <Text className={`${HEADING} mb-2`}>
            <Text className={HEADING}>{kana}</Text> is also written
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {spellings.map((other) => (
              <Pressable
                key={other.id}
                accessibilityRole="link"
                onPress={() => tabRouter.pushName(other.id)}
                className="rounded-lg bg-secondary px-2.5 py-1.5 active:opacity-70"
              >
                <Text className="text-lg text-foreground">{other.kanji ?? other.kana}</Text>
              </Pressable>
            ))}
          </View>
        </Card>
      )}
    </ScrollView>
  );
}
