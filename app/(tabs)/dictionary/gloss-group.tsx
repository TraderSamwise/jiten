import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { LoadFailed } from "@/components/LoadFailed";
import { Text } from "@/components/ui/text";
import { EntryCard } from "@/components/EntryCard";
import { useDatabase } from "@/db/provider";
import { getEntries } from "@/db/search";
import type { DictEntry } from "@/db/types";
import { useTextParams } from "@/hooks/useTextParams";
import { reasonOf } from "@/lib/reason-of";
import { useSidePadding } from "@/lib/use-container-width";

/** The words of one meaning. The address names them, so a reload shows them again. */
export default function GlossGroupScreen() {
  const side = useSidePadding("list");
  const rowSide = useSidePadding("list", "px-4");
  const { dictDb } = useDatabase();
  const { gloss = "", ids = "" } = useTextParams<{ gloss?: string; ids?: string }>();
  const [entries, setEntries] = useState<DictEntry[]>();
  const [failure, setFailure] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!dictDb) return;
    let dropped = false;
    setFailure(undefined);
    getEntries(dictDb, [...new Set(ids.split(",").map(Number).filter(Boolean))])
      .then((found) => !dropped && setEntries(found))
      .catch((err) => {
        console.warn("[GlossGroup] could not load the words", err);
        if (!dropped) setFailure(`The words could not be loaded: ${reasonOf(err)}`);
      });
    return () => {
      dropped = true;
    };
  }, [dictDb, ids, attempt]);

  const renderItem = useCallback(
    ({ item }: { item: DictEntry }) => <EntryCard entry={item} showsMarks />,
    [],
  );

  return (
    <View className="flex-1 bg-background">
      <View className="pt-4 pb-2" style={{ paddingHorizontal: rowSide }}>
        <Text className="text-xl font-bold text-foreground">{gloss}</Text>
      </View>
      {failure ? (
        <LoadFailed message={failure} onRetry={() => setAttempt((count) => count + 1)} />
      ) : entries ? (
        <FlashList
          data={entries}
          renderItem={renderItem}
          keyExtractor={(item) => item.id.toString()}
          contentContainerStyle={{ paddingHorizontal: side, paddingBottom: 20 }}
          ListEmptyComponent={
            <Text className="pt-10 text-center text-muted-foreground">No words found</Text>
          }
        />
      ) : (
        <ActivityIndicator className="mt-10" size="large" />
      )}
    </View>
  );
}
