import React from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";

/** In the place of a list that could not be loaded. */
export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <View className="items-center px-8 py-8">
      <Text className="mb-4 text-center text-muted-foreground">{message}</Text>
      <Button label="Try again" variant="outline" size="sm" onPress={onRetry} />
    </View>
  );
}
