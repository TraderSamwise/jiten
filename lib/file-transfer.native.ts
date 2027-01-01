import type { DocumentPickerAsset } from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { Platform, Share } from "react-native";
import type { FileToRead } from "./backup-reader";
import type { MadeFile } from "./file-transfer";

/** One file is written after the other, as all have the same name until they are complete. */
let lastWriting = Promise.resolve();

export async function makeFile(
  filename: string,
  pieces: Iterable<string> | AsyncIterable<string>,
  mimeType: string,
): Promise<MadeFile> {
  const file = new File(Paths.cache, filename);
  const writing = lastWriting.then(() => {
    if (file.exists) file.delete();
    return writeWhole(file, pieces);
  });
  lastWriting = writing.catch(() => {});
  await writing;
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
  const unfinished = new File(Paths.cache, "unfinished-export");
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
