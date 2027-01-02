import { playSound } from "@/lib/audio-player";
import { NotFetchedError, type Recordings } from "@/lib/recordings";

let latest = 0;
/** What plays by itself and comes later than this would sound over the next word. */
const LATE_MS = 2000;

/**
 * Play the recording of a dictionary entry in place of what played before.
 * Returns true once it plays, false if there is none, it cannot be played, or another
 * was asked for meanwhile: reading it takes a moment, and only the last one is wanted.
 */
export async function playEntryAudio(
  recordings: Recordings,
  entryId: number,
  /**
   * For who taps a button: that it did not play, and whether it could not be fetched. Without it
   * the word plays by itself, and is silent if it fails, as a dialog would hold up a session.
   */
  onFailure?: (isNotFetched: boolean) => void,
): Promise<boolean> {
  const request = ++latest;
  const askedAt = Date.now();
  const isLate = () => recordings.isFetched && !onFailure && Date.now() - askedAt > LATE_MS;
  const isWanted = () => request === latest && !isLate();
  try {
    const audio = await recordings.read(entryId);
    if (!isWanted()) return false;
    if (!audio) {
      onFailure?.(false);
      return false;
    }
    const isPlaying = await playSound(audio, isWanted, !!onFailure);
    if (!isPlaying && isWanted()) onFailure?.(false);
    return isPlaying;
  } catch (err) {
    // On the web one that has to give way to the next fails.
    if (!isWanted()) return false;
    console.warn("[Audio] Playback error:", err);
    onFailure?.(err instanceof NotFetchedError);
    return false;
  }
}
