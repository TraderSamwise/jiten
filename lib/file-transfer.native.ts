import type { DocumentPickerAsset } from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { Platform, Share } from "react-native";
import type { FileToRead } from "./backup-reader";
import type { MadeFile } from "./file-transfer";

/**
 * Each file has a name of its own until it is complete, as two can be made at once. Neither may
 * wait for the other: a backup holds the database, which an export needs to go on. Counted from
 * the start of the app, so that what a closed one left is written over.
 */
let begun = 0;

export async function makeFile(
  filename: string,
  pieces: Iterable<string> | AsyncIterable<string>,
  mimeType: string,
): Promise<MadeFile> {
  const file = new File(Paths.cache, filename);
  if (file.exists) file.delete();
  await writeWhole(file, pieces);
  return { share: () => share(file, mimeType) };
}

async function share(file: File, mimeType: string): Promise<void> {
  // Only the first says whether the user closed the share sheet without a choice.
  if (Platform.OS === "ios") {
    const { action } = await Share.share({ url: file.uri }).catch((err) => {
      throw new Error(err?.message ?? String(err)); // It is no `Error`.
    });
    if (action === Share.dismissedAction)
      throw new Error("The export was cancelled, so no file was saved.");
  } else {
    await shareAsync(file.uri, { mimeType });
  }
}

/** The file has its name only once it is complete, as the app can be closed at any time. */
async function writeWhole(file: File, pieces: Iterable<string> | AsyncIterable<string>) {
  const unfinished = new File(Paths.cache, `unfinished-export-${++begun}`);
  unfinished.create({ overwrite: true });
  try {
    const encoder = new TextEncoder();
    const handle = unfinished.open();
    let length = 0;
    try {
      for await (const piece of pieces) {
        const bytes = encoder.encode(piece);
        handle.writeBytes(bytes);
        length += bytes.length;
      }
    } finally {
      handle.close();
    }
    if (unfinished.size !== length) throw new Error("The file could not be written whole.");
    if (file.exists) file.delete(); // One of the same name that was made meanwhile.
    unfinished.move(file);
  } catch (err) {
    if (unfinished.exists) unfinished.delete();
    throw err;
  }
}

export async function withPickedFile<T>(
  { uri }: DocumentPickerAsset,
  work: (file: FileToRead) => Promise<T>,
): Promise<T> {
  const file = new File(uri);
  const handle = file.open();
  try {
    return await work({
      size: file.size,
      read: async (from, length) => {
        handle.offset = from;
        return handle.readBytes(length);
      },
    });
  } finally {
    handle.close();
  }
}
