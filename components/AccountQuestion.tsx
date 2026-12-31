import React, { useCallback, useEffect, useRef } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { AccountPage } from "@/components/AccountPage";
import { FirstSyncQuestion } from "@/components/FirstSyncQuestion";
import { Button } from "@/components/ui/button";
import { useSync, type SyncChoice } from "@/db/sync-provider";
import { confirm } from "@/lib/confirm";

function DifferentAccount() {
  const { needsReconciliation, hasUnsentChanges, switchError, resolveReconciliation } = useSync();
  const prompted = useRef(false);
  /** Only the last question counts. On Android another alert closes it, which answers it with no. */
  const questions = useRef(0);

  const ask = useCallback(() => {
    prompted.current = true;
    const question = hasUnsentChanges
      ? "This device has data from a different account, and some of its changes may not have been uploaded. If you continue, they will be lost. To keep them, cancel and sign in to that account again so it can sync, or cancel and export your data in Settings first. Continue?"
      : "This device has data from a different account. Signing in will replace local data with your cloud data. To keep a copy, cancel and export your data in Settings first. Continue?";
    const number = ++questions.current;
    // One dialog for both: on Android a second one would close the first.
    confirm("Different account", switchError ? `${switchError}\n\n${question}` : question).then(
      (proceed) => {
        if (number !== questions.current) return;
        resolveReconciliation(proceed);
        prompted.current = false;
      },
    );
  }, [hasUnsentChanges, switchError, resolveReconciliation]);

  useEffect(() => {
    if (needsReconciliation && !prompted.current) ask();
  }, [needsReconciliation, ask]);

  if (!needsReconciliation) return null;
  return (
    <AccountPage
      title="Different account"
      description="This device has data from a different account. Jiten waits for your answer before it opens anything."
    >
      <Button label="Show the question" onPress={ask} />
    </AccountPage>
  );
}

function FirstSync() {
  const { needsFirstSyncChoice, switchError, resolveFirstSyncChoice } = useSync();

  // A new account's cloud is empty, so one wrong tap could take all there is.
  const choose = async (choice: SyncChoice) => {
    const isSure =
      choice === "merge" ||
      (await confirm(
        "Delete the data on this device?",
        "All lists, cards, books and notes on this device are deleted, and only what is in your cloud account is left. If the account is new, that is nothing.",
      ));
    if (isSure) resolveFirstSyncChoice(choice);
    return isSure;
  };

  if (!needsFirstSyncChoice) return null;
  return <FirstSyncQuestion onChoice={choose} error={switchError} />;
}

/**
 * The screens, and over them what has to be answered before this account has data here. A page and
 * no `Modal`: iOS refuses to present one while the sign-in page is up or on its way out, React
 * Native neither says so nor tries again, and the question was lost (JTN-309).
 */
export function AccountQuestion({ children }: { children: React.ReactNode }) {
  const { needsReconciliation, needsFirstSyncChoice, answering } = useSync();
  const isCovered = needsReconciliation || needsFirstSyncChoice || answering !== null;
  const screens = useRef<View>(null);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    (screens.current as unknown as HTMLElement | null)?.toggleAttribute("inert", isCovered);
  }, [isCovered]);

  return (
    <View style={{ flex: 1 }}>
      <View
        ref={screens}
        style={{ flex: 1 }}
        // Else it would come and go with the props below, and the native pages in it move house.
        collapsable={false}
        accessibilityElementsHidden={isCovered}
        importantForAccessibility={isCovered ? "no-hide-descendants" : "auto"}
      >
        {children}
      </View>
      <DifferentAccount />
      <FirstSync />
      {answering && (
        <AccountPage
          title="One moment"
          description={
            answering === "sign-out"
              ? "You are being signed out."
              : "Jiten prepares the data on this device for your account."
          }
        >
          <ActivityIndicator />
        </AccountPage>
      )}
    </View>
  );
}
