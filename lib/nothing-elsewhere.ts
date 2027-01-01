import AsyncStorage from "@react-native-async-storage/async-storage";

/** The account that had nothing in the cloud when this device last knew: just made here, or never synced. */
const KEY = "account-with-nothing-elsewhere";

const warn = (err: unknown) => console.warn("[nothing-elsewhere] could not keep the note:", err);

export const noteNothingElsewhere = (userId: string): Promise<void> =>
  AsyncStorage.setItem(KEY, userId).catch(warn);

export const isNothingElsewhere = async (userId: string): Promise<boolean> =>
  (await AsyncStorage.getItem(KEY).catch(() => null)) === userId;

export const forgetNothingElsewhere = (): Promise<void> => AsyncStorage.removeItem(KEY).catch(warn);
