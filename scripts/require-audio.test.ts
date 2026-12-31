import Database from "better-sqlite3";
import { spawnSync } from "child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");

describe("require-audio.mjs", () => {
  let dir: string;
  let audioPath: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "require-audio-"));
    for (const sub of ["scripts", "assets"]) mkdirSync(path.join(dir, sub));
    copyFileSync(
      path.join(ROOT, "scripts/require-audio.mjs"),
      path.join(dir, "scripts/require-audio.mjs"),
    );
    symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
    audioPath = path.join(dir, "assets/dictionary-audio.db");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function check() {
    const { status, stdout } = spawnSync(process.execPath, ["scripts/require-audio.mjs"], {
      cwd: dir,
      encoding: "utf8",
    });
    return { status, stdout };
  }
  function writeAudio(rows: number) {
    const db = new Database(audioPath);
    db.exec("CREATE TABLE word_audio (entry_id INTEGER)");
    for (let id = 1; id <= rows; id++) db.prepare("INSERT INTO word_audio VALUES (?)").run(id);
    db.close();
  }

  it("runs before every publish:dict", () => {
    const { scripts } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
    expect(scripts["publish:dict"]).toBeDefined();
    expect(scripts["prepublish:dict"]).toBe("node scripts/require-audio.mjs");
  });

  it("lets a file with audio pass", () => {
    writeAudio(1);
    expect(check()).toEqual({ status: 0, stdout: "" });
  });

  it("refuses one without audio, and names the way to the published one", () => {
    writeAudio(0);
    const { status, stdout } = check();
    expect(status).toBe(1);
    expect(stdout).toContain("dictionary-audio.db has no audio in it. Nothing uploaded.");
    expect(stdout).toContain("gh release download v1");
  });

  it("refuses one that is no database", () => {
    writeFileSync(audioPath, "Not Found, but long enough to be read as the start of a page");
    const { status, stdout } = check();
    expect(status).toBe(1);
    expect(stdout).toContain("dictionary-audio.db cannot be read");
  });

  it("leaves a missing file to publish:dict", () => {
    expect(check()).toEqual({ status: 0, stdout: "" });
  });
});
