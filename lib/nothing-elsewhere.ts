import AsyncStorage from "@react-native-async-storage/async-storage";

/** That an account had nothing in the cloud when this device last knew: just made here, or never synced. */
const keyOf = (userId: string) => `nothing_elsewhere_${userId}`;

const warn = (err: unknown) => console.warn("[nothing-elsewhere] could not keep the note:", err);

export const noteNothingElsewhere = (userId: string): Promise<void> =>
  AsyncStorage.setItem(keyOf(userId), "1").catch(warn);

export const isNothingElsewhere = async (userId: string): Promise<boolean> =>
  (await AsyncStorage.getItem(keyOf(userId)).catch(() => null)) !== null;

export const forgetNothingElsewhere = (userId: string): Promise<void> =>
  AsyncStorage.removeItem(keyOf(userId)).catch(warn);
