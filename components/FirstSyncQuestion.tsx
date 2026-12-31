import React from "react";
import { AccountPage } from "@/components/AccountPage";
import { SyncChoiceButtons } from "@/components/SyncChoiceModal";
import type { SyncChoice } from "@/db/sync-provider";

interface FirstSyncQuestionProps {
  /** False, once it is known, if the user thought better of it. The question then goes on. */
  onChoice: (choice: SyncChoice) => unknown;
  /** Why the last answer could not be carried out. */
  error: string | null;
}

export function FirstSyncQuestion({ onChoice, error }: FirstSyncQuestionProps) {
  return (
    <AccountPage
      title="Existing Local Data"
      description={
        error
          ? `${error}\n\nPlease choose again.`
          : "You have data on this device. Merge it with what is in your cloud account, or delete it and use only the cloud data?"
      }
    >
      <SyncChoiceButtons onChoice={onChoice} />
    </AccountPage>
  );
}
