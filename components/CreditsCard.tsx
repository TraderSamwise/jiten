import React from "react";

import { Card, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Text } from "@/components/ui/text";
import { TextLink } from "@/components/ui/text-link";
import { CREDITS, NOTICES_URL } from "@/lib/credits";
import { openPage } from "@/lib/support";

export function CreditsCard() {
  return (
    <Card className="mb-4">
      <CardTitle className="text-base">Credits</CardTitle>
      <Separator className="my-2" />
      {CREDITS.map(({ source, text, licence, url }) => (
        <Text key={source} className="mb-2 text-sm text-muted-foreground">
          {text}
          {licence ? ` Licensed under ${licence}.` : ""}{" "}
          <TextLink
            className="text-sm text-muted-foreground underline"
            accessibilityLabel={`Source: ${source}`}
            onPress={() => void openPage(url)}
          >
            Source
          </TextLink>
        </Text>
      ))}
      <TextLink
        className="text-sm text-muted-foreground underline"
        onPress={() => void openPage(NOTICES_URL)}
      >
        All notices and licences
      </TextLink>
    </Card>
  );
}
