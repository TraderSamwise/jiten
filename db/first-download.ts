let isRunning = false;

/** Whether the first screen waits for a dictionary just now, as none is here or only one too old. */
export const isFirstDownloadRunning = () => isRunning;

/** In memory, so that a download which never ends, or ends with the app, is forgotten by the next start. */
export async function asFirstDownload(download: Promise<void>): Promise<void> {
  isRunning = true;
  try {
    await download;
  } finally {
    isRunning = false;
  }
}
