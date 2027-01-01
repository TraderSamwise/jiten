import type { DocumentPickerAsset } from "expo-document-picker";
import type { FileToRead } from "./backup-reader";

export async function saveAndShareFile(
  filename: string,
  pieces: Iterable<string>,
  mimeType: string,
): Promise<void> {
  // The browser keeps blobs outside the page, so that this holds one piece at a time.
  const stored: Blob[] = [];
  for (const piece of pieces) stored.push(new Blob([piece]));
  const blob = new Blob(stored, { type: mimeType });
  // Fails if the browser had no room for a part of it, which the download would not tell us.
  await blob.slice(-1).arrayBuffer();

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function withPickedFile<T>(
  { file, uri }: DocumentPickerAsset,
  work: (file: FileToRead) => Promise<T>,
): Promise<T> {
  // Neither is in the memory of the page: the browser reads the part that is asked for.
  const blob: Blob = file ?? (await (await fetch(uri)).blob());
  return work({
    size: blob.size,
    read: async (from, length) =>
      new Uint8Array(await blob.slice(from, from + length).arrayBuffer()),
  });
}
