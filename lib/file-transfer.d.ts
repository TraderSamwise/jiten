/**
 * Give the user a file, written piece by piece. Rejects if it could not be written whole, and
 * where the system tells (not on Android, nor in a browser) also if the user cancelled.
 */
export function saveAndShareFile(
  filename: string,
  pieces: Iterable<string>,
  mimeType: string,
): Promise<void>;
