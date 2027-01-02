import { isFirstDownloadRunning } from "@/db/first-download";
import { reloadApp } from "@/lib/restart-app";
import { captureException } from "@/lib/sentry";

/**
 * Loads a newer version of the app, if there is one, and starts it. Not in the middle of the first
 * download, which would begin again from zero: the version is stored by then, and the next start
 * of the app opens it by itself.
 */
export async function openNewestVersion(): Promise<void> {
  try {
    const Updates = await import("expo-updates");
    const update = await Updates.checkForUpdateAsync();
    if (!update.isAvailable) return;
    await Updates.fetchUpdateAsync();
    if (isFirstDownloadRunning()) {
      console.log("[Update] Loaded. It opens at the next start, as the dictionary is on its way.");
      return;
    }
    await reloadApp();
  } catch (e) {
    console.log("OTA update check failed:", e);
    captureException(e, { tags: { type: "ota_update" } });
  }
}
