import { Platform } from "react-native";
import { alert } from "@/lib/confirm";

/** Starts the app again, or says with `ifNot` that the user has to. */
export async function restartApp(ifNot: string): Promise<void> {
  if (Platform.OS === "web") return window.location.reload();
  try {
    const Updates = await import("expo-updates");
    await Updates.reloadAsync();
  } catch {
    alert("Restart required", ifNot);
  }
}
