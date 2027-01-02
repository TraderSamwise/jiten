import React from "react";
import { View } from "react-native";

import { TextLink } from "@/components/ui/text-link";
import { openPage, PRIVACY_URL, SUPPORT_URL } from "@/lib/support";
import { cn } from "@/lib/utils";

const PAGES = [
  { label: "Privacy policy", url: PRIVACY_URL },
  { label: "Support", url: SUPPORT_URL },
];

export function PageLinks({ className }: { className?: string }) {
  return (
    <View className={cn("flex-row flex-wrap gap-x-6 gap-y-2", className)}>
      {PAGES.map(({ label, url }) => (
        <TextLink
          key={url}
          className="text-sm text-muted-foreground underline"
          onPress={() => void openPage(url)}
        >
          {label}
        </TextLink>
      ))}
    </View>
  );
}
