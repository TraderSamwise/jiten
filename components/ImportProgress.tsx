import React from "react";
import { View } from "react-native";
import { Text } from "@/components/ui/text";

/** How much of a list is stored, from 0 to 1, over the page. Nothing with null. */
export function ImportProgress({ done }: { done: number | null }) {
  if (done === null) return null;
  const percent = `${Math.round(done * 100)}%` as const;
  return (
    <View
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
      className="items-center justify-center"
    >
      <View className="rounded-2xl bg-background p-6 items-center w-64">
        <View className="w-full h-2 bg-secondary rounded-full mb-2 overflow-hidden">
          <View className="h-full bg-primary rounded-full" style={{ width: percent }} />
        </View>
        <Text className="text-foreground font-medium">Importing... {percent}</Text>
      </View>
    </View>
  );
}
