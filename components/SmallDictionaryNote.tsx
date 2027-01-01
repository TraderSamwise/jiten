import React from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { useSmallDictionary } from "@/hooks/useSmallDictionary";

/** Below "nothing found" while only the small dictionary is there, which may just lack the word. */
export function SmallDictionaryNote() {
  const small = useSmallDictionary();
  if (!small) return null;
  return (
    <View className="items-center px-8 pt-2">
      <Text className="text-center text-sm text-muted-foreground">{small.text}</Text>
      {small.action && <Button className="mt-3" variant="outline" size="sm" {...small.action} />}
    </View>
  );
}
