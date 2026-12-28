// expo-file-system spoils the file at the path it is given when a download fails:
// Android truncates it before the bytes arrive, and both platforms save an error page
// there. So a download goes beside the installed file and replaces it only once whole.
type FileSystem = typeof import("expo-file-system/legacy");
type DownloadResult = import("expo-file-system/legacy").FileSystemDownloadResult;
type OnData = import("expo-file-system/legacy").FileSystemNetworkTaskProgressCallback<
  import("expo-file-system/legacy").DownloadProgressData
>;

/** Fetches `url` into `path`; resolves with nothing when the download was stopped. */
export type Transfer = (
  fileSystem: FileSystem,
  url: string,
  path: string,
  onData: OnData,
) => Promise<DownloadResult | null | undefined>;

const transferOnce: Transfer = (fileSystem, url, path, onData) =>
  fileSystem.createDownloadResumable(url, path, {}, onData).downloadAsync();

/** SQLite replays these into whatever database has the name, whoever wrote them. */
const JOURNAL_SUFFIXES = ["-wal", "-shm", "-journal"];
const DOWNLOAD_SUFFIX = ".download";

/**
 * On a connection of its own. By default a second open of a path is handed the first one,
 * which goes on reading the file that a download has since replaced.
 */
export async function openDbFile(filename: string) {
  const SQLite = await import("expo-sqlite");
  return SQLite.openDatabaseAsync(filename, { useNewConnection: true });
}

/** Also while it is open, which expo-sqlite refuses. Its space is free once it is closed. */
export async function deleteDbFile(filename: string): Promise<void> {
  const fileSystem = await import("expo-file-system/legacy");
  for (const suffix of ["", ...JOURNAL_SUFFIXES, DOWNLOAD_SUFFIX]) {
    const path = `${fileSystem.documentDirectory}SQLite/${filename}${suffix}`;
    await fileSystem.deleteAsync(path, { idempotent: true });
  }
}

export async function installDbFile(options: {
  /** Names the tier in the error a failed download throws. */
  label: string;
  url: string;
  filename: string;
  onProgress?: (progress: number) => void;
  transfer?: Transfer;
}): Promise<void> {
  const { label, url, filename, onProgress, transfer = transferOnce } = options;
  const fileSystem = await import("expo-file-system/legacy");

  const dbDir = `${fileSystem.documentDirectory}SQLite/`;
  await fileSystem.makeDirectoryAsync(dbDir, { intermediates: true });
  const installedPath = `${dbDir}${filename}`;
  const downloadPath = `${installedPath}${DOWNLOAD_SUFFIX}`;
  const remove = (path: string) => fileSystem.deleteAsync(path, { idempotent: true });

  // An app killed mid-download leaves its file behind, and the space is needed.
  await remove(downloadPath);
  try {
    const result = await transfer(fileSystem, url, downloadPath, (data) =>
      onProgress?.(data.totalBytesWritten / data.totalBytesExpectedToWrite),
    );
    if (result?.status !== 200) {
      throw new Error(`${label} download failed with status ${result?.status}`);
    }
    // Before the move: killed between the two, the old database can lose its last
    // writes, where the new one would be corrupted by the old one's journal.
    for (const suffix of JOURNAL_SUFFIXES) await remove(`${installedPath}${suffix}`);
    await fileSystem.moveAsync({ from: downloadPath, to: installedPath });
  } catch (err) {
    await remove(downloadPath).catch((cleanupErr) =>
      console.warn(`[DB] Could not remove ${filename}${DOWNLOAD_SUFFIX}:`, cleanupErr),
    );
    throw err;
  }
}
