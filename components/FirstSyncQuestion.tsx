import React, { useEffect, useRef, useState } from "react";
import { BackHandler, Platform, View } from "react-native";
import { AccountPage } from "@/components/AccountPage";
import { Button } from "@/components/ui/button";
import type { FirstSyncAnswer } from "@/db/sync-provider";

interface FirstSyncQuestionProps {
  onChoice: (answer: FirstSyncAnswer) => void;
  /** Why the last answer could not be carried out. */
  error: string | null;
}

/** The buttons of the second page lie about where the finger was for the one that leads to it. */
const NO_SECOND_TAP_MS = 700;

/** A new account's cloud is empty, so one wrong tap could take all there is: it asks twice. */
export function FirstSyncQuestion({ onChoice, error }: FirstSyncQuestionProps) {
  const [isDeleting, setIsDeleting] = useState(false);
  const [isReady, setIsReady] = useState(false);
  useEffect(() => {
    if (!isDeleting) return;
    const timer = setTimeout(() => setIsReady(true), NO_SECOND_TAP_MS);
    const back = () => {
      setIsDeleting(false);
      return true;
    };
    const button =
      Platform.OS === "android" ? BackHandler.addEventListener("hardwareBackPress", back) : null;
    return () => {
      clearTimeout(timer);
      setIsReady(false);
      button?.remove();
    };
  }, [isDeleting]);
  // A second tap can come before the question has gone, and undo what the first one chose.
  const isAnswered = useRef(false);
  const answer = (choice: FirstSyncAnswer) => () => {
    if (isAnswered.current) return;
    isAnswered.current = true;
    onChoice(choice);
  };
  const signOut = (
    <Button
      label="Sign Out, Change Nothing"
      variant="ghost"
      disabled={isDeleting && !isReady}
      onPress={answer("sign-out")}
    />
  );

  if (isDeleting)
    return (
      <AccountPage
        key="delete"
        title="Delete the data on this device?"
        description="All lists, cards, books and notes on this device are deleted, and only what is in your cloud account is left. If the account is new, that is nothing."
      >
        <View className="gap-2">
          <Button label="Back" disabled={!isReady} onPress={() => setIsDeleting(false)} />
          {signOut}
          <Button
            className="mt-4"
            label="Delete and Use Cloud Data"
            variant="destructive"
            disabled={!isReady}
            onPress={answer("use-cloud")}
          />
        </View>
      </AccountPage>
    );
  return (
    <AccountPage
      key="choose"
      title="Existing Local Data"
      description={
        error
          ? `${error}\n\nPlease choose again.`
          : "You have data on this device. Merge it with what is in your cloud account, or delete it and use only the cloud data? If you are not sure, sign out: everything on this device stays as it is."
      }
    >
      <View className="gap-2">
        <Button label="Merge" onPress={answer("merge")} />
        <Button label="Use Cloud Data" variant="outline" onPress={() => setIsDeleting(true)} />
        {signOut}
      </View>
    </AccountPage>
  );
}
