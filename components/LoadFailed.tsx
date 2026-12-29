import React from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/button";
import { AnnouncedText } from "@/components/ui/announced-text";

/** In the place of a list that could not be loaded. */
export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View className="items-center px-8 py-8">
      <AnnouncedText className="mb-4 text-center text-muted-foreground">{message}</AnnouncedText>
      <Button label="Try again" variant="outline" size="sm" onPress={onRetry} />
    </View>
  );
}
