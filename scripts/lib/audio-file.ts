import Database from "better-sqlite3";
import * as fs from "fs";

/**
 * Moves the word audio out of a dictionary into a file of its own. Without any, as when no
 * GOOGLE_TTS_API_KEY is set, a file that is there stays as it is. Says whether it was written.
 */
export function moveAudioToOwnFile(db: Database.Database, audioPath: string): boolean {
  const count = db.prepare("SELECT count(*) FROM word_audio").pluck().get() as number;
  const isWritten = count > 0 || !fs.existsSync(audioPath);
  if (isWritten) {
    fs.rmSync(audioPath, { force: true });
    const audioDb = new Database(audioPath);
    audioDb.pragma("journal_mode = WAL");
    audioDb.exec(`
      CREATE TABLE word_audio (
        entry_id INTEGER NOT NULL,
        reading TEXT NOT NULL,
        audio BLOB NOT NULL,
        source TEXT NOT NULL,
        format TEXT NOT NULL,
        PRIMARY KEY (entry_id, reading)
      );
    `);
    const insert = audioDb.prepare(
      "INSERT INTO word_audio (entry_id, reading, audio, source, format) VALUES (?, ?, ?, ?, ?)",
    );
    const rows = db.prepare("SELECT entry_id, reading, audio, source, format FROM word_audio");
    audioDb.transaction(() => {
      for (const row of rows.raw().iterate()) insert.run(...(row as unknown[]));
    })();
    audioDb.exec("CREATE INDEX idx_word_audio_entry ON word_audio(entry_id)");
    audioDb.exec("VACUUM");
    audioDb.close();
  }
  db.exec("DROP TABLE word_audio");
  console.log(
    isWritten
      ? `  ${count} audio entries copied to audio DB`
      : "  No audio was made, so the audio DB was left as it is",
  );
  return isWritten;
}
