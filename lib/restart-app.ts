import { Platform } from "react-native";
import { quietDatabases } from "@/db/quiet";
import { alert } from "@/lib/confirm";

/** The one way to load the app again on a phone. Fails if it cannot be, and then it goes on. */
export async function reloadApp(): Promise<void> {
  const Updates = await import("expo-updates");
  const goOn = await quietDatabases();
  try {
    // It answers while the app still runs, so nothing may start after it either.
    await Updates.reloadAsync();
  } catch (err) {
    goOn();
    throw err;
  }
}

/** Starts the app again, or says with `ifNot` that the user has to. */
export async function restartApp(ifNot: string): Promise<void> {
  if (Platform.OS === "web") return window.location.reload();
  try {
    await reloadApp();
  } catch {
    alert("Restart required", ifNot);
  }
}
