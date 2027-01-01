import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useDatabase } from "@/db/provider";

/** Whether the download banner lies above the tabs, as it does where no home bar leaves it room below. */
export function useIsUnderBanner(): boolean {
  const insets = useSafeAreaInsets();
  const { backgroundStatus } = useDatabase();
  return (
    Platform.OS !== "web" &&
    insets.bottom === 0 &&
    backgroundStatus.some(({ state }) => state === "downloading" || state === "importing")
  );
}
