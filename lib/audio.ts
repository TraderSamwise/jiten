import { playSound } from "@/lib/audio-player";
import { NotFetchedError, type Recordings } from "@/lib/recordings";

let latest = 0;

/**
 * Play the recording of a dictionary entry in place of what played before.
 * Returns true once it plays, false if there is none, it cannot be played, or another
 * was asked for meanwhile: reading it takes a moment, and only the last one is wanted.
 */
export async function playEntryAudio(
  recordings: Recordings,
  entryId: number,
  /** For who taps a button. Playing by itself stays silent, as a dialog would hold a session. */
  onNotFetched?: () => void,
): Promise<boolean> {
  const request = ++latest;
  const isWanted = () => request === latest;
  try {
    const audio = await recordings.read(entryId);
    if (!audio || !isWanted()) return false;
    return await playSound(audio, isWanted);
  } catch (err) {
    // On the web one that has to give way to the next fails.
    if (!isWanted()) return false;
    console.warn("[Audio] Playback error:", err);
    if (err instanceof NotFetchedError) onNotFetched?.();
    return false;
  }
}
