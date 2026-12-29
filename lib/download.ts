import { proxyUrl } from "./proxy";
import { tryAgainIn } from "./try-again";

/** How long a site may send nothing. A slow one that still sends has all the time it needs. */
export const SILENCE_MS = 30_000;

const STOPPED = "The site stopped answering. Please try again.";
const LOST = "The connection to the site was lost. Please try again.";

/** A site answered, but not with what was asked for. */
export class RefusedDownload extends Error {
  constructor(
    failure: string,
    readonly status: number,
    retryAfter: string | null,
  ) {
    const reason = status === 429 ? `too many requests. ${tryAgainIn(Number(retryAfter))}` : status;
    super(`${failure}: ${reason}`);
  }
}

/**
 * What is at an address, whole. Every book, chapter and list comes in through here,
 * so that none can wait for ever: Android sets no limit of its own, nor does the web.
 *
 * An XMLHttpRequest, because `fetch` on iOS and Android does not tell when data comes in.
 */
export function download(url: string, failure: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    let silence: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      clearTimeout(silence);
      const since = Date.now();
      silence = setTimeout(() => {
        // Much too late means the app was asleep, and what came in meanwhile is yet to be told.
        if (Date.now() - since > SILENCE_MS * 1.2) return heard();
        reject(new Error(STOPPED));
        request.abort();
      }, SILENCE_MS);
    };
    const fail = (message: string) => () => {
      clearTimeout(silence);
      reject(new Error(message));
    };

    request.open("GET", proxyUrl(url));
    request.responseType = "arraybuffer";
    request.onreadystatechange = () => {
      if (request.readyState < 4) heard();
    };
    request.onprogress = heard;
    request.onerror = fail(LOST);
    request.ontimeout = fail(STOPPED);
    request.onload = () => {
      clearTimeout(silence);
      const { status, response } = request;
      if (status < 200 || status > 299)
        reject(new RefusedDownload(failure, status, request.getResponseHeader("Retry-After")));
      else resolve(new Uint8Array(response ?? new ArrayBuffer(0)));
    };
    heard();
    request.send();
  });
}
