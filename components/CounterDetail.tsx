import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { Text } from "@/components/ui/text";
import { Card } from "@/components/ui/card";
import { EntryCard } from "@/components/EntryCard";
import { KanjiLinks } from "@/components/KanjiLinks";
import { useDatabase } from "@/db/provider";
import { getCounter, getNounsForCounter } from "@/db/counter-search";
import { getEntries } from "@/db/search";
import type { DictEntry } from "@/db/types";
import { useFromExtendedData } from "@/hooks/useFromExtendedData";
import { useSidePadding } from "@/lib/use-container-width";

/** With fewer the list would look as if it were unfinished. */
const LEAST_NOUNS = 3;

const renderNoun = ({ item }: { item: DictEntry }) => <EntryCard entry={item} />;

interface CounterDetailProps {
  counterId: number;
}

export function CounterDetail({ counterId }: CounterDetailProps) {
  const side = useSidePadding("list");
  const { dictDb, extendedDb, isReady } = useDatabase();
  const { data: counter, instead } = useFromExtendedData("counter", counterId, getCounter);
  const [words, setWords] = useState<{ id: number; entries: DictEntry[] }>();
  const entries = words?.id === counterId ? words.entries : [];

  useEffect(() => {
    if (!isReady || !dictDb || !extendedDb) return;
    let cancelled = false;
    getNounsForCounter(dictDb, counterId)
      .then((ids) => (ids.length >= LEAST_NOUNS ? getEntries(dictDb, ids) : []))
      .then((entries) => {
        if (!cancelled) setWords({ id: counterId, entries });
      })
      .catch((err) => console.warn("[CounterDetail] could not load the nouns", err));
    return () => {
      cancelled = true;
    };
  }, [extendedDb, dictDb, isReady, counterId]);

  if (instead) return instead;

  return (
    <View className="flex-1 bg-background">
      <FlashList
        data={entries}
        renderItem={renderNoun}
        keyExtractor={(entry) => String(entry.id)}
        contentContainerStyle={{ paddingVertical: 16, paddingHorizontal: side }}
        ListHeaderComponent={
          <View>
            <View className="mb-4 items-center">
              <KanjiLinks text={counter.counterKanji} />
              <Text className="mt-1 text-lg text-muted-foreground">{counter.counterReading}</Text>
              {counter.counterGloss && (
                <Text className="mt-1 text-center text-sm text-muted-foreground">
                  {counter.counterGloss}
                </Text>
              )}
            </View>

            <Card className="mb-4">
              <Text className="text-sm font-medium text-muted-foreground mb-2">Readings</Text>
              {counter.readings.map((r) => (
                <View
                  key={r.number}
                  className="flex-row items-center py-2 border-b border-border/30 last:border-b-0"
                >
                  <Text className="w-10 text-base text-muted-foreground">{r.number}</Text>
                  <Text className="w-20 text-lg font-medium text-foreground">
                    {r.combinedKanji}
                  </Text>
                  <Text className="flex-1 text-base text-foreground">{r.reading}</Text>
                </View>
              ))}
            </Card>

            {entries.length > 0 && (
              <Text className="text-sm font-medium text-muted-foreground mb-2">
                Words counted with {counter.counterKanji}
              </Text>
            )}
          </View>
        }
      />
    </View>
  );
}
