import React from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { Pressable } from "@/components/ui/pressable";
import { useSmallDictionary } from "@/hooks/useSmallDictionary";
import { X } from "@/lib/icons";

/** While only the small dictionary is there: below "nothing found", as it may just lack the word, and in Settings. */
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

/** Below a word that was found in the reader, which can be just a part of the one on the page. */
export function SmallDictionaryLine({ onHide }: { onHide: () => void }) {
  const small = useSmallDictionary();
  if (!small) return null;
  return (
    <View className="mt-2 flex-row items-start gap-2 border-t border-border pt-2">
      <View className="flex-1">
        <Text className="text-xs text-muted-foreground">
          {`Only common words are here so far, so this can be just a part of the word. ${small.next}`}
        </Text>
        {small.action && (
          <Pressable onPress={small.action.onPress} className="self-start py-1">
            <Text className="text-xs font-medium text-primary">{small.action.label}</Text>
          </Pressable>
        )}
      </View>
      <Pressable onPress={onHide} className="p-1" accessibilityLabel="Hide this note">
        <X size={14} className="text-muted-foreground" />
      </Pressable>
    </View>
  );
}
