import { Platform } from "react-native";
import { isNativeModuleAvailable } from "@/lib/native-guard";

/** Or in a browser: large background downloads are not for mobile data. */
export async function isOnWifi(): Promise<boolean> {
  if (Platform.OS === "web" || !isNativeModuleAvailable("ExpoNetwork")) return true;
  try {
    const Network = require("expo-network");
    const state = await Network.getNetworkStateAsync();
    return state.type === Network.NetworkStateType.WIFI;
  } catch {
    // Module check passed but call failed — assume WiFi
    return true;
  }
}
