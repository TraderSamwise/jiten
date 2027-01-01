import { useEffect, useState } from "react";
import { useSync } from "@/db/sync-provider";

/** Whether the banner says that a sync failed: for 15 seconds, or until the next one starts. */
export function useShowsSyncError(): boolean {
  const { syncStatus } = useSync();
  const [isShown, setIsShown] = useState(false);
  useEffect(() => {
    setIsShown(syncStatus === "error");
    if (syncStatus !== "error") return;
    const timer = setTimeout(() => setIsShown(false), 15_000);
    return () => clearTimeout(timer);
  }, [syncStatus]);
  return isShown;
}
