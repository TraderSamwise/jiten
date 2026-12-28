import type { SQLiteDatabase } from "expo-sqlite";
import { playSound } from "@/lib/audio-player";

let latest = 0;

/**
 * Play the audio of a dictionary entry in place of what played before.
 * Returns true once it plays, false if there is none, it cannot be played, or another
 * was asked for meanwhile: reading it takes a moment, and only the last one is wanted.
 */
export async function playEntryAudio(db: SQLiteDatabase, entryId: number): Promise<boolean> {
  const request = ++latest;
  const isWanted = () => request === latest;
  try {
    const row = await db.getFirstAsync<{ audio: ArrayBuffer }>(
      "SELECT audio FROM word_audio WHERE entry_id = ? LIMIT 1",
      [entryId],
    );
    if (!row?.audio || !isWanted()) return false;
    return await playSound(row.audio, isWanted);
  } catch (err) {
    // On the web one that has to give way to the next fails.
    if (isWanted()) console.warn("[Audio] Playback error:", err);
    return false;
  }
}
