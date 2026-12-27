/**
 * Puts a downloaded database in place on native, for every dictionary tier.
 *
 * expo-file-system writes to the path it is given even when the download fails:
 * Android truncates the file and fills it as bytes arrive, and iOS replaces it
 * with whatever the server sent, an error page included. So the bytes go to a
 * file beside the installed one, which is replaced only by a complete download.
 */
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
  const downloadPath = `${installedPath}.download`;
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
    // Before the move: killed between the two, the old database is still itself,
    // where the new one would be opened with the old one's journal.
    for (const suffix of JOURNAL_SUFFIXES) await remove(`${installedPath}${suffix}`);
    await fileSystem.moveAsync({ from: downloadPath, to: installedPath });
  } catch (err) {
    await remove(downloadPath).catch((cleanupErr) =>
      console.warn(`[DB] Could not remove ${filename}.download:`, cleanupErr),
    );
    throw err;
  }
}
