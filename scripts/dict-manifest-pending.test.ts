import { spawnSync } from "child_process";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = path.resolve(__dirname, "dict-manifest-pending.mjs");

const manifest = (base: number, extended: number, strokes: number, course = 1) =>
  JSON.stringify(
    {
      version: base,
      strokes: { version: strokes },
      extended: { version: extended },
      course: { version: course },
    },
    null,
    2,
  );

describe("dict-manifest-pending", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "dict-manifest-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function compare(local: string, published: string) {
    const file = path.join(dir, "local.json");
    writeFileSync(file, local);
    const { status, stdout } = spawnSync(process.execPath, [SCRIPT, file], {
      input: published,
      encoding: "utf8",
    });
    return { live: status === 0, pending: stdout.trim() };
  }

  it("is live once every tier matches", () => {
    expect(compare(manifest(23, 4, 3), manifest(23, 4, 3))).toEqual({ live: true, pending: "" });
  });

  it.each([
    ["base", manifest(22, 4, 3), "base (CDN shows v22, waiting for v23)"],
    ["extended", manifest(23, 3, 3), "extended (CDN shows v3, waiting for v4)"],
    ["strokes", manifest(23, 4, 2), "strokes (CDN shows v2, waiting for v3)"],
    ["course", manifest(23, 4, 3, 0), "course (CDN shows v0, waiting for v1)"],
  ])("waits when only the %s tier changed, and names it", (_tier, published, pending) => {
    expect(compare(manifest(23, 4, 3), published)).toEqual({ live: false, pending });
  });

  it.each([
    ["an empty reply", ""],
    ["an error page", "<html><body>Not Found</body></html>"],
    ["a truncated manifest", manifest(23, 4, 3).slice(0, 40)],
    ["JSON that is not a manifest", "null"],
    ["a manifest without the sub-tiers", '{"version": 23}'],
  ])("does not take %s for a match", (_name, published) => {
    const { live, pending } = compare(manifest(23, 4, 3), published);
    expect(live).toBe(false);
    expect(pending).toContain("extended (CDN shows no version, waiting for v4)");
  });

  it("does not match a version missing on both sides", () => {
    expect(compare('{"version": 23}', '{"version": 23}').live).toBe(false);
  });
});
