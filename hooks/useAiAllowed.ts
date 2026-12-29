import { useCallback } from "react";
import { useAtom } from "jotai";

import { useAuth } from "@/lib/auth";
import { aiAllowedUserIdsAtom } from "@/stores/settings";

/** Whether the account that is signed in lets its text go to OpenAI, on this device. */
export function useAiAllowed(): [boolean, (isAllowed: boolean) => void] {
  const { userId } = useAuth();
  const [userIds, setUserIds] = useAtom(aiAllowedUserIdsAtom);

  const setAllowed = useCallback(
    (isAllowed: boolean) => {
      if (!userId) return;
      setUserIds((before) => {
        const others = before.filter((id) => id !== userId);
        return isAllowed ? [...others, userId] : others;
      });
    },
    [userId, setUserIds],
  );

  return [!!userId && userIds.includes(userId), setAllowed];
}
