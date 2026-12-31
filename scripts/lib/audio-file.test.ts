import Database from "better-sqlite3";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_AUDIO_VERSION } from "../../db/dict-version";
import { audioVersionAfter, moveAudioToOwnFile } from "./audio-file";

describe("the audio of a dictionary built from scratch", () => {
  let dir: string;
  let audioPath: string;
  let db: Database.Database;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    dir = mkdtempSync(path.join(tmpdir(), "audio-file-"));
    audioPath = path.join(dir, "dictionary-audio.db");
    db = new Database(":memory:");
    db.exec(`
      CREATE TABLE word_audio (entry_id INTEGER, reading TEXT, audio BLOB, source TEXT, format TEXT);
      CREATE TABLE entries (id INTEGER, common INTEGER);
      INSERT INTO entries VALUES (1, 1), (2, 0);
    `);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  const addAudio = () =>
    db
      .prepare("INSERT INTO word_audio VALUES (1, 'いち', ?, 'tts', 'mp3')")
      .run(Buffer.from("mp3"));
  const readAudio = () => {
    const audioDb = new Database(audioPath, { readonly: true });
    const rows = audioDb.prepare("SELECT * FROM word_audio").all();
    audioDb.close();
    return rows;
  };
  const hasAudioTable = () =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'word_audio'").get() !== undefined;

  it("takes the place of the file that is there", () => {
    writeFileSync(audioPath, "the one before");
    addAudio();
    expect(moveAudioToOwnFile(db, audioPath)).toBe(true);
    expect(readAudio()).toEqual([
      { entry_id: 1, reading: "いち", audio: Buffer.from("mp3"), source: "tts", format: "mp3" },
    ]);
    expect(hasAudioTable()).toBe(false);
  });

  it("leaves that file as it is if none was made", () => {
    writeFileSync(audioPath, "the one before");
    expect(moveAudioToOwnFile(db, audioPath)).toBe(false);
    expect(readFileSync(audioPath, "utf8")).toBe("the one before");
    expect(hasAudioTable()).toBe(false);
  });

  it("leaves that file as it is if some word got none, as when the service failed", () => {
    writeFileSync(audioPath, "the one before");
    addAudio();
    db.exec("INSERT INTO entries VALUES (3, 1)");
    expect(moveAudioToOwnFile(db, audioPath)).toBe(false);
    expect(readFileSync(audioPath, "utf8")).toBe("the one before");
  });

  it("takes what was made if no file is there", () => {
    addAudio();
    db.exec("INSERT INTO entries VALUES (3, 1)");
    expect(moveAudioToOwnFile(db, audioPath)).toBe(true);
    expect(readAudio()).toHaveLength(1);
  });

  it("has another version only if the file was written", () => {
    expect(audioVersionAfter({ version: 28, audioVersion: 24 }, false)).toBe(24);
    expect(audioVersionAfter({ version: 28 }, false)).toBe(FIRST_AUDIO_VERSION);
    expect(audioVersionAfter({ version: 28, audioVersion: 24 }, true)).toBe(29);
  });

  it("is an empty file if none was made and none is there", () => {
    expect(moveAudioToOwnFile(db, audioPath)).toBe(true);
    expect(readAudio()).toEqual([]);
  });
});
