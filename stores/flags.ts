import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { flagsIn, isOnFor, type Flag } from "@/lib/flags";

/** The flags of the account that is signed in. `useAccountFlags()` keeps them. */
export const useFlagsStore = create<{ account: readonly Flag[] }>(() => ({ account: [] }));

/** Whether to show this part of the app. In a component `useFeature()`, which follows a change. */
export const isFeatureOn = (flag: Flag): boolean => isOnFor(flag, useFlagsStore.getState().account);

export const useFeature = (flag: Flag): boolean => useFlagsStore((s) => isOnFor(flag, s.account));

/** The flags as Clerk last gave them. It keeps no user itself for a start without a connection. */
const STORED_KEY = "account-flags";

export async function readStoredFlags(): Promise<Flag[]> {
  try {
    return flagsIn(JSON.parse((await AsyncStorage.getItem(STORED_KEY)) ?? "null"));
  } catch (err) {
    console.warn("[flags] could not read the flags of the last start", err);
    return [];
  }
}

/** Without flags nothing is stored, so that a sign-out leaves nothing of the account. */
export async function storeFlags(flags: readonly Flag[]): Promise<void> {
  try {
    if (flags.length === 0) return await AsyncStorage.removeItem(STORED_KEY);
    const metadata = { flags: Object.fromEntries(flags.map((flag) => [flag, true])) };
    await AsyncStorage.setItem(STORED_KEY, JSON.stringify(metadata));
  } catch (err) {
    console.warn("[flags] could not store the flags", err);
  }
}
