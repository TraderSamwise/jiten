import AsyncStorage from "@react-native-async-storage/async-storage";

/** The account that was made on this device and has not synced yet, so nothing of it is elsewhere. */
const KEY = "account-made-here";

const warn = (err: unknown) => console.warn("[new-account] could not keep the note:", err);

export const noteAccountMadeHere = (userId: string): Promise<void> =>
  AsyncStorage.setItem(KEY, userId).catch(warn);

export const wasAccountMadeHere = async (userId: string): Promise<boolean> =>
  (await AsyncStorage.getItem(KEY).catch(() => null)) === userId;

export const forgetAccountMadeHere = (): Promise<void> => AsyncStorage.removeItem(KEY).catch(warn);
