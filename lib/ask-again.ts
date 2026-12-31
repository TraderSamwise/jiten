/** A server that has too much to do, or takes the one who asks for somebody who asks too often. */
export class RefusedError extends Error {
  readonly retryAfter: string | null;

  constructor(retryAfter?: string | null) {
    super("The dictionary server has too much to do just now. Wait a minute, then try again.");
    this.name = "RefusedError";
    this.retryAfter = retryAfter ?? null;
  }
}

/** GitHub refuses with 403 as well as with 429. */
export const isRefusal = (status: number): boolean =>
  status === 403 || status === 429 || status >= 500;

const PAUSES_MS = [3_000, 8_000];
const LONGEST_WAIT_S = 60;

/** GitHub asks for five minutes, for which nobody waits, and often answers the next request. */
function pauseAfter({ retryAfter }: RefusedError, usual: number): number {
  const seconds = /^\d+$/.test(retryAfter ?? "") ? Number(retryAfter) : 0;
  return seconds > 0 && seconds <= LONGEST_WAIT_S ? seconds * 1000 : usual;
}

/** Asks up to twice more if the server refuses. Any other failure is told at once. */
export async function askAgainIfRefused<T>(ask: () => Promise<T>): Promise<T> {
  for (const usual of PAUSES_MS) {
    try {
      return await ask();
    } catch (err) {
      if (!(err instanceof RefusedError)) throw err;
      const pause = pauseAfter(err, usual);
      console.warn(`[DB] The server refused, asking again in ${pause / 1000} s`);
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  return ask();
}
