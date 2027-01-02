import { Platform } from "react-native";

/**
 * More than a phone may have memory for, and no book or list has as much. A list of 10,000 words
 * with a dozen reviews each has about half of this.
 */
export const MOST_BYTES = 50_000_000;

/**
 * The bytes of a file that the user picked, for `decodeText()`. Not as UTF-8 text: of a file in
 * another encoding, iOS gives an error and Android a replacement character for each byte.
 */
export async function readPickedFile(uri: string): Promise<Uint8Array> {
  if (Platform.OS === "web") return new Uint8Array(await (await fetch(uri)).arrayBuffer());
  const { readAsStringAsync, EncodingType } = await import("expo-file-system/legacy");
  const binary = atob(await readAsStringAsync(uri, { encoding: EncodingType.Base64 }));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
