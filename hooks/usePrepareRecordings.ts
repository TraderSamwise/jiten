import { useEffect } from "react";
import { useDatabase } from "@/db/provider";

/** Has the recordings of these words here before they play by themselves, where they are fetched. */
export function usePrepareRecordings(isPlaying: boolean, entryIds: (number | undefined)[]) {
  const { recordings } = useDatabase();
  const ids = entryIds.filter((id) => id !== undefined).join();
  useEffect(() => {
    if (!isPlaying || !recordings || !ids) return;
    for (const id of ids.split(",")) recordings.prepare(Number(id));
  }, [isPlaying, recordings, ids]);
}
