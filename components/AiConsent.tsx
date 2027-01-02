import React, { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { SwitchRow } from "@/components/ui/switch-row";
import { Text } from "@/components/ui/text";
import { useAiAllowed } from "@/hooks/useAiAllowed";
import { setAiConsent } from "@/lib/ai-consent";
import { useAuth } from "@/lib/auth";
import { useFeature } from "@/stores/flags";

/** Has to name all that the app gives to `requestAi()`. */
const SENT = [
  "To explain a sentence: the text you selected and the title of the book.",
  "For example sentences and games: the words, with their readings, meanings, part of speech and level.",
];
/** Only the course has them. */
const SENT_FOR_STORIES =
  "For a kanji story: the kanji, its keyword, which can be your own, and the names of its parts, with notes on the kanji from other sources.";

function WhatIsSent() {
  const hasRtk = useFeature("rtk");
  const sent = hasRtk ? [...SENT, SENT_FOR_STORIES] : SENT;
  return (
    <View className="gap-2">
      <Text className="text-sm text-foreground">
        {hasRtk
          ? "Explanations, example sentences, sentence games and kanji stories"
          : "Explanations, example sentences and sentence games"}{" "}
        are written by the AI of OpenAI, another company. When you use one, Jiten sends OpenAI:
      </Text>
      {sent.map((line) => (
        <Text key={line} className="text-sm text-muted-foreground">
          {line}
        </Text>
      ))}
      <Text className="text-sm text-foreground">
        Your name, email and account are not sent. This is optional, and everything else works
        without it.
      </Text>
    </View>
  );
}

interface AiConsentDialogProps {
  visible: boolean;
  onAllow: () => void;
  onClose: () => void;
}

export function AiConsentDialog({ visible, onAllow, onClose }: AiConsentDialogProps) {
  return (
    <Dialog
      visible={visible}
      onClose={onClose}
      title="Use AI features?"
      actions={
        <View className="flex-row gap-2">
          <Button className="flex-1" variant="outline" label="Not now" onPress={onClose} />
          <Button className="flex-1" label="Allow" onPress={onAllow} />
        </View>
      }
    >
      <WhatIsSent />
      <Text className="mt-2 text-sm text-foreground">You can change this in Settings.</Text>
    </Dialog>
  );
}

/** Answers `requireAiConsent()` for the account that is signed in. One dialog serves all who wait. */
export function AiConsent() {
  const { isSignedIn, userId } = useAuth();
  const hasAccount = isSignedIn && userId !== "local";
  const [allowed, setAllowed] = useAiAllowed();
  const allowedNow = useRef(allowed);
  const [asking, setAsking] = useState(false);
  const waiting = useRef<((isAllowed: boolean) => void)[]>([]);

  const answer = useCallback((isAllowed: boolean) => {
    waiting.current.splice(0).forEach((resolve) => resolve(isAllowed));
    setAsking(false);
  }, []);

  useEffect(() => {
    if (!hasAccount) return;
    const takeBack = setAiConsent({
      isAllowed: () => allowedNow.current,
      ask: () =>
        new Promise((resolve) => {
          waiting.current.push(resolve);
          setAsking(true);
        }),
    });
    return () => {
      takeBack();
      answer(false);
    };
  }, [hasAccount, userId, answer]);

  // Not where it is tapped: another window, or the settings read late, can say so too.
  useEffect(() => {
    allowedNow.current = allowed;
    if (allowed) answer(true);
  }, [allowed, answer]);

  return (
    <AiConsentDialog
      visible={asking && !allowed}
      onAllow={() => setAllowed(true)}
      onClose={() => answer(false)}
    />
  );
}

/** Where the answer can be changed. */
export function AiSettingsCard() {
  const [allowed, setAllowed] = useAiAllowed();
  return (
    <Card className="mb-4">
      <CardTitle className="text-base">AI features</CardTitle>
      <Separator className="my-2" />
      <WhatIsSent />
      <SwitchRow
        label="Allow AI features"
        value={allowed}
        onValueChange={setAllowed}
        className="mt-2 py-2"
      />
    </Card>
  );
}
