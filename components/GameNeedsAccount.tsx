import React from "react";
import { View } from "react-native";
import { SignInButton } from "@/components/SignInButton";
import { Text } from "@/components/ui/text";
import { useIsSignedOut } from "@/lib/auth";

/** Why a game with sentences by the AI cannot start, and for who is signed out the way to it. */
export function GameNeedsAccount() {
  if (useIsSignedOut())
    return (
      <View className="mb-4 flex-row items-center gap-3">
        <Text className="flex-1 text-sm text-foreground">
          The sentences of this game are written by AI. That needs a free account.
        </Text>
        <SignInButton />
      </View>
    );
  return (
    <Text className="mb-4 text-center text-sm text-destructive">
      The sentences of this game are written anew each round. That needs an account and a
      connection.
    </Text>
  );
}
