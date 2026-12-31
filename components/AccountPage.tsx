import React from "react";
import { Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";

interface AccountPageProps {
  title: string;
  description: string;
  children: React.ReactNode;
}

/** Over the whole app, which has no data to show until the account's question is answered. */
export function AccountPage({ title, description, children }: AccountPageProps) {
  const insets = useSafeAreaInsets();
  return (
    // On web the app is only as wide as its column, and the bar behind the tabs is as the window.
    <View
      className="absolute inset-0 bg-background"
      style={Platform.OS === "web" ? { position: "fixed" as "absolute" } : undefined}
    >
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          paddingHorizontal: 24,
          paddingTop: insets.top + 12,
          paddingBottom: insets.bottom + 12,
        }}
      >
        <View className="w-full max-w-[500px] self-center">
          <AnnouncedText role="heading" className="text-xl font-semibold text-foreground">
            {title}
          </AnnouncedText>
          <Text className="mb-6 mt-2 text-base text-muted-foreground">{description}</Text>
          {children}
        </View>
      </ScrollView>
    </View>
  );
}
