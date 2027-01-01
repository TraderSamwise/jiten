import { Platform } from "react-native";
import { deleteDownloadedData, fetchManifest } from "@/db/dict-download";
import { alert } from "@/lib/confirm";

/** Deletes what was downloaded, and nothing of the user's, and starts again, which loads it anew. */
export async function resetDictionary(): Promise<void> {
  try {
    // Without a connection there would be no dictionary at all.
    await fetchManifest();
  } catch (err) {
    console.warn("[DB] The dictionary was not reset:", err);
    alert(
      "Nothing was deleted",
      "The dictionary cannot be loaded right now. Check your connection, or try again later.",
    );
    return;
  }
  try {
    await deleteDownloadedData();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    alert("Reset incomplete", `${reason}\n\nPlease close and reopen the app.`);
    return;
  }
  if (Platform.OS === "web") {
    window.location.reload();
    return;
  }
  try {
    const Updates = await import("expo-updates");
    await Updates.reloadAsync();
  } catch {
    alert("Restart required", "Please close and reopen the app to complete the reset.");
  }
}
