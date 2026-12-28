import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY = "last_signed_in_user";

export async function getLastUser(): Promise<string | null> {
  return AsyncStorage.getItem(KEY);
}

export async function setLastUser(userId: string): Promise<void> {
  await AsyncStorage.setItem(KEY, userId);
}

/** Refuse to go on if this device's data is not recorded as belonging to `userId`. */
export async function requireOwner(userId: string): Promise<void> {
  if ((await getLastUser()) !== userId)
    throw new Error("The data on this device is not recorded as belonging to this account.");
}
