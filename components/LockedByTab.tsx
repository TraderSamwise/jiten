import React from "react";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";

/** In a browser: another tab keeps the files, and does not answer. */
export function LockedByTab() {
  return (
    <>
      <AnnouncedText className="text-sm text-destructive text-center mb-2">
        The database is locked by another tab.
      </AnnouncedText>
      <Text className="text-sm text-muted-foreground text-center mb-4">
        Close any other Jiten tabs, then tap Retry. If that doesn't work, close all tabs and reopen.
      </Text>
      <Button label="Retry" onPress={() => window.location.reload()} />
    </>
  );
}
