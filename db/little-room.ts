/** The drivers often drop SQLite's reason, so that a full phone can look like any other failure. */
const LITTLE_ROOM = 50 * 1024 * 1024;

/** On a phone. False if that cannot be known. */
export async function hasLittleRoom(): Promise<boolean> {
  const { getFreeDiskStorageAsync } = await import("expo-file-system/legacy");
  const free = await getFreeDiskStorageAsync().catch(() => null);
  return typeof free === "number" && free < LITTLE_ROOM;
}
