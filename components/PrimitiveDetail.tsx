import React, { useEffect, useState } from "react";
import { View, ScrollView, ActivityIndicator } from "react-native";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Card } from "@/components/ui/card";
import { CourseNotReady } from "@/components/CourseNotReady";
import { LoadFailed } from "@/components/LoadFailed";
import { PrimitiveGlyph } from "@/components/PrimitiveGlyph";
import type { Frames } from "@/db/course";
import { useDatabase } from "@/db/provider";
import { useTabRouter } from "@/lib/navigation";
import { reasonOf } from "@/lib/reason-of";
import { strokeCountLabel } from "@/lib/stroke-count";
import {
  getPrimitiveAsync,
  getKanjiUsingPrimitiveAsync,
  getKanjiBatchAsync,
} from "@/db/kanji-search";
import type { Primitive, KanjiCharacter } from "@/db/types";
import { useSidePadding } from "@/lib/use-container-width";

interface PrimitiveDetailProps {
  primitiveId: number;
}

type Status = "loading" | "no-tier" | "not-found" | "failed" | "ready";

/** Sort kanji by Heisig index (nulls last), then frequency rank (nulls last). */
const byHeisigThenFrequency = (frames: Frames) => (a: KanjiCharacter, b: KanjiCharacter) => {
  const last = Number.MAX_SAFE_INTEGER;
  const [ha, hb] = [a, b].map(({ literal }) => frames.get(literal)?.index ?? last);
  if (ha !== hb) return ha - hb;
  return (a.frequencyRank ?? last) - (b.frequencyRank ?? last);
};

export function PrimitiveDetail({ primitiveId }: PrimitiveDetailProps) {
  const side = useSidePadding("list", "px-4");
  const { dictDb, course, isReady } = useDatabase();
  const tabRouter = useTabRouter();
  const [primitive, setPrimitive] = useState<Primitive | null>(null);
  const [kanji, setKanji] = useState<KanjiCharacter[]>([]);
  const [status, setStatus] = useState<Status>("loading");
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isReady) return;
    // It downloads in the background.
    if (!course) {
      setStatus("no-tier");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    getPrimitiveAsync(course.db, primitiveId)
      .then(async (prim) => {
        if (cancelled) return;
        if (!prim) {
          setStatus("not-found");
          return;
        }
        setPrimitive(prim);
        try {
          const literals = await getKanjiUsingPrimitiveAsync(course.db, primitiveId);
          if (cancelled) return;
          const list =
            dictDb && literals.length > 0 ? await getKanjiBatchAsync(dictDb, literals) : [];
          if (cancelled) return;
          setKanji(list.sort(byHeisigThenFrequency(course.frames)));
        } catch {
          // Reverse-index/batch hiccup: still show the primitive, just no "appears in" list.
        }
        if (!cancelled) setStatus("ready");
      })
      .catch((err) => {
        console.warn("[PrimitiveDetail] could not load the primitive", err);
        if (cancelled) return;
        setReason(reasonOf(err));
        setStatus("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [course, dictDb, isReady, primitiveId, attempt]);

  if (status === "loading") {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <ActivityIndicator />
      </View>
    );
  }

  if (status === "no-tier") {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <CourseNotReady />
      </View>
    );
  }

  if (status === "failed") {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <LoadFailed
          message={`The primitive could not be loaded: ${reason}`}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      </View>
    );
  }

  if (status === "not-found" || !primitive) {
    return (
      <View className="flex-1 items-center justify-center bg-background px-8">
        <Text className="text-center text-base text-muted-foreground">Primitive not found.</Text>
      </View>
    );
  }

  return (
    <ScrollView
      className="flex-1 bg-background pt-4"
      contentContainerStyle={{ paddingHorizontal: side }}
    >
      {/* Hero: the primitive's shape (real glyph, or RTK-font substitute) over its keyword. */}
      <View className="mb-4 items-center">
        <PrimitiveGlyph
          glyph={primitive.realGlyph}
          displayGlyph={primitive.displayGlyph}
          className="mb-1 text-6xl font-bold text-foreground"
        />
        <Text className="text-3xl font-bold text-foreground">
          {primitive.keyword ?? "Primitive"}
        </Text>
        <View className="mt-2 flex-row gap-2">
          <Text className="text-sm text-muted-foreground">primitive element</Text>
          {primitive.strokes != null && (
            <Text className="text-sm text-muted-foreground">
              · {strokeCountLabel(primitive.strokes)}
            </Text>
          )}
        </View>
      </View>

      {kanji.length > 0 && (
        <Card className="mb-3">
          <Text className="mb-2 text-sm font-medium text-muted-foreground">
            Appears in {kanji.length} kanji
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {kanji.map((k) => {
              const keyword = course?.frames.get(k.literal)?.keyword;
              return (
                <Pressable
                  key={k.literal}
                  onPress={() => tabRouter.pushKanji(k.literal)}
                  className="items-center rounded-lg bg-secondary px-2.5 py-1.5 active:opacity-70"
                >
                  <Text className="text-xl font-bold text-foreground">{k.literal}</Text>
                  {keyword && (
                    <Text className="text-xs text-muted-foreground" numberOfLines={1}>
                      {keyword}
                    </Text>
                  )}
                </Pressable>
              );
            })}
          </View>
        </Card>
      )}
    </ScrollView>
  );
}
