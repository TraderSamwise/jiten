import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { megabytes, type BackgroundDownloadItem } from "@/db/dict-download";
import { whyNotStored } from "@/db/not-stored";
import { useDatabase } from "@/db/provider";
import { hasAllEntries } from "@/db/search";

const COMING = "The full dictionary is being downloaded.";
const NEXT: Partial<Record<BackgroundDownloadItem["state"], string>> = {
  pending: COMING,
  downloading: COMING,
  importing: COMING,
  deferred: "The full dictionary will be downloaded once you are on Wi-Fi.",
  error: "The full dictionary could not be downloaded.",
};

/** By the open dictionary, so that what is shown by it need not come a moment late. */
const known = new WeakMap<object, boolean>();

interface SmallDictionary {
  /** That it is the small one, and what becomes of the full one. */
  text: string;
  next: string;
  action: { label: string; onPress: () => void } | null;
}

/** Null with the full dictionary, and until it is known which one is open. */
export function useSmallDictionary(): SmallDictionary | null {
  const { dictDb, backgroundStatus, fullDownload, retryBackgroundDownloads } = useDatabase();
  const [, setAnswered] = useState<object | null>(null);
  useEffect(() => {
    if (!dictDb || known.has(dictDb)) return;
    let isCurrent = true;
    hasAllEntries(dictDb).then(
      (hasAll) => {
        known.set(dictDb, !hasAll);
        if (isCurrent) setAnswered(dictDb);
      },
      (err) => console.warn("[DB] Could not tell which dictionary this is:", err),
    );
    return () => {
      isCurrent = false;
    };
  }, [dictDb]);
  if (!dictDb || !known.get(dictDb)) return null;

  const full = backgroundStatus.find(({ key }) => key === "full-dict");
  const hasFailed = full?.state === "error";
  // The browser cannot store it, so it is not downloaded again in this tab.
  const refusal = hasFailed && Platform.OS === "web" && whyNotStored("full-dict");
  const next =
    refusal ||
    (hasFailed && full.reason) ||
    (full && NEXT[full.state]) ||
    "The full dictionary is still to come.";
  const text = `Only the most common words are here so far. ${next}`;
  if (hasFailed && !refusal)
    return { text, next, action: { label: "Try again", onPress: retryBackgroundDownloads } };
  if (full?.state === "deferred" && fullDownload) {
    const label = `Download now (${megabytes(fullDownload.sizeBytes)})`;
    return { text, next, action: { label, onPress: fullDownload.startNow } };
  }
  return { text, next, action: null };
}
