let isRunning = false;

/** Whether somebody who starts for the first time waits for the dictionary just now. */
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
