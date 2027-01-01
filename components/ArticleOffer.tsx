import React from "react";
import { ScrollView, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { siteOf } from "@/lib/web-address";

interface ArticleOfferProps {
  title: string;
  url: string;
  /** The titles of the unsaved articles that make room for it. */
  pushedOut: string[];
  onImport: () => void;
  onCancel: () => void;
}

/** An article that came by a link, before it is stored. */
export function ArticleOffer({ title, url, pushedOut, onImport, onCancel }: ArticleOfferProps) {
  return (
    <ScrollView
      className="flex-1 bg-background"
      contentContainerClassName="grow items-center justify-center px-6 py-10"
    >
      <View className="w-full max-w-[500px]">
        <Text role="heading" className="text-xl font-semibold text-foreground">
          Import this article?
        </Text>
        <Text className="mt-4 text-lg text-foreground" numberOfLines={4}>
          {title || "Untitled Article"}
        </Text>
        <Text className="mt-1 text-sm text-muted-foreground" numberOfLines={1}>
          {siteOf(url) ?? "The link names no website."}
        </Text>
        {pushedOut.length > 0 && (
          <Text className="mt-4 text-sm text-foreground">
            {`Jiten keeps the ten unsaved articles that you used last. To make room, this one removes: ${pushedOut.join(", ")}. To keep it, cancel and save it in your library first.`}
          </Text>
        )}
        <View className="mt-6 gap-2">
          <Button label="Import" onPress={onImport} />
          <Button label="Cancel" variant="outline" onPress={onCancel} />
        </View>
      </View>
    </ScrollView>
  );
}
