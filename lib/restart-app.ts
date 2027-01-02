import { Platform } from "react-native";
import { quietDatabases } from "@/db/quiet";
import { alert } from "@/lib/confirm";

const ANSWER_LIMIT_MS = 3_000;
let reloading: Promise<void> | null = null;

async function reload(): Promise<void> {
  const Updates = await import("expo-updates");
  const goOn = await quietDatabases();
  // A reload waits behind an update that is still on its way, and until then the app is in use.
  const timer = setTimeout(goOn, ANSWER_LIMIT_MS);
  try {
    // It answers while the app still runs, so nothing may start after it either.
    await Updates.reloadAsync();
  } catch (err) {
    clearTimeout(timer);
    goOn();
    throw err;
  }
}

/**
 * The one way to load the app again on a phone, once for all who ask meanwhile. Fails if it cannot
 * be, and then the app goes on.
 */
export const reloadApp = (): Promise<void> =>
  (reloading ??= reload().finally(() => (reloading = null)));

/** Starts the app again, or says with `ifNot` that the user has to. */
export async function restartApp(ifNot: string): Promise<void> {
  if (Platform.OS === "web") return window.location.reload();
  try {
    await reloadApp();
  } catch {
    alert("Restart required", ifNot);
  }
}
