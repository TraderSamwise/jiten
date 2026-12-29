import { spawnSync } from "child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const DB_FILES = [
  "dictionary.db",
  "dictionary-mini.db",
  "dictionary-audio.db",
  "dictionary-strokes.db",
  "dictionary-extended.db",
  "dictionary-course.db",
];

/**
 * Runs a copy of the script in a directory of its own. PATH holds only stubs and
 * the few tools the script reads with, so nothing here can reach the real release.
 */
describe("publish-dict.sh", () => {
  let dir: string;
  let uploads: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "publish-dict-"));
    uploads = path.join(dir, "uploads.log");
    for (const sub of ["scripts", "assets", "bin"]) mkdirSync(path.join(dir, sub));
    for (const script of ["publish-dict.sh", "dict-manifest-pending.mjs"]) {
      copyFileSync(path.resolve(__dirname, script), path.join(dir, "scripts", script));
    }
    for (const file of DB_FILES) writeFileSync(path.join(dir, "assets", file), "db");
    stub("gh", `echo "$@" >> "${uploads}"`);
    stub("curl", `cat "${path.join(dir, "assets", "dict-manifest.json")}"`);
    stub("sleep", "exit 0");
    stub("node", `exec "${process.execPath}" "$@"`);
    for (const tool of ["dirname", "basename", "du", "cut", "cat"]) {
      stub(tool, `PATH=/usr/bin:/bin exec ${tool} "$@"`);
    }
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function stub(name: string, body: string) {
    writeFileSync(path.join(dir, "bin", name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }

  function publish(manifest: string) {
    writeFileSync(path.join(dir, "assets", "dict-manifest.json"), manifest);
    const { status, stdout } = spawnSync("/bin/bash", [path.join(dir, "scripts/publish-dict.sh")], {
      env: { NODE_ENV: "test", PATH: path.join(dir, "bin") },
      encoding: "utf8",
    });
    return { status, stdout, uploaded: existsSync(uploads) };
  }

  it("uploads when every tier has a version", () => {
    const { status, uploaded } = publish(
      '{"version": 23, "strokes": {"version": 3}, "extended": {"version": 4}, "course": {"version": 1}}',
    );
    expect({ status, uploaded }).toEqual({ status: 0, uploaded: true });
    expect(readFileSync(uploads, "utf8")).toContain("release upload v1");
  });

  it.each([
    [
      "the manifest yarn build:db writes",
      '{"version": 23, "strokes": {"version": 3}}',
      "no version for: extended, course\n",
    ],
    [
      "a manifest without the course",
      '{"version": 23, "strokes": {"version": 3}, "extended": {"version": 4}}',
      "no version for: course\n",
    ],
    [
      "a manifest without strokes",
      '{"version": 23, "extended": {"version": 4}, "course": {"version": 1}}',
      "no version for: strokes\n",
    ],
    [
      "a manifest without a base version",
      '{"strokes": {"version": 3}, "extended": {"version": 4}, "course": {"version": 1}}',
      "no version for: base\n",
    ],
    [
      "a manifest with only the base",
      '{"version": 23}',
      "no version for: extended, strokes, course\n",
    ],
    [
      "a section without a version",
      '{"version": 23, "strokes": {"version": 3}, "extended": {"sizeBytes": 1}, "course": {"version": 1}}',
      "no version for: extended\n",
    ],
    [
      "a truncated manifest",
      '{"version": 23,',
      "no version for: base, extended, strokes, course\n",
    ],
  ])("refuses %s before anything is uploaded", (_name, manifest, message) => {
    const { status, stdout, uploaded } = publish(manifest);
    expect({ status, uploaded }).toEqual({ status: 1, uploaded: false });
    expect(stdout).toContain(message);
  });
});
