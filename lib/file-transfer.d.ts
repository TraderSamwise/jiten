import type { DocumentPickerAsset } from "expo-document-picker";
import type { FileToRead } from "./backup-reader";

/** A file that is whole, outside the memory of the app. */
export interface MadeFile {
  /**
   * Gives it to the user. Rejects if it cannot, and where the system tells (not on Android, nor
   * in a browser) also if the user cancelled.
   */
  share(): Promise<void>;
}

/** Writes a file piece by piece. Rejects if it could not be written whole. */
export function makeFile(
  filename: string,
  pieces: Iterable<string> | AsyncIterable<string>,
  mimeType: string,
): Promise<MadeFile>;

/** Gives `work` a file that the user picked, to be read part by part. */
export function withPickedFile<T>(
  picked: DocumentPickerAsset,
  work: (file: FileToRead) => Promise<T>,
): Promise<T>;
