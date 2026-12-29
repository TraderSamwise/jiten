import { useEffect, useLayoutEffect, useState } from "react";
import { AppState } from "react-native";
import { useAuth, useIsAccountConfirmed, useUser } from "@/lib/auth";
import { flagsIn, type Flag } from "@/lib/flags";
import { readStoredFlags, storeFlags, useFlagsStore } from "@/stores/flags";

function confirm(flags: Flag[]) {
  useFlagsStore.setState({ account: flags });
  storeFlags(flags);
}

/**
 * Gives the store the flags of whoever is signed in: at the start, with another account, and
 * when the app comes back into view. False until they are known, so that the first frame
 * already has them. Until Clerk's server has said who that is, they are those of the last start.
 */
export function useAccountFlags(): boolean {
  const isConfirmed = useIsAccountConfirmed();
  const { userId } = useAuth();
  const { user } = useUser();
  const [isKnown, setIsKnown] = useState(false);
  const flags = flagsIn(userId ? user?.publicMetadata : null);

  // Before anything is painted.
  useLayoutEffect(() => {
    if (isConfirmed) {
      confirm(flags);
      setIsKnown(true);
      return;
    }
    let isCurrent = true;
    readStoredFlags().then((stored) => {
      if (!isCurrent) return;
      useFlagsStore.setState({ account: stored });
      setIsKnown(true);
    });
    return () => {
      isCurrent = false;
    };
  }, [isConfirmed, userId, flags.join()]);

  useEffect(() => {
    if (!user) return;
    let isCurrent = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      user.reload().then(
        (fresh) => isCurrent && fresh.createdAt && confirm(flagsIn(fresh.publicMetadata)),
        (err) => console.warn("[flags] could not ask for the account's flags", err),
      );
    });
    return () => {
      isCurrent = false;
      subscription.remove();
    };
  }, [user]);

  return isKnown;
}
