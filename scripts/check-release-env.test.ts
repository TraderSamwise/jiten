import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const FILES = [
  "eas.json",
  "environment.d.ts",
  "lib/envContract.js",
  "lib/envRuntime.ts",
  "scripts/check-release-env.js",
];
const APPLE = "EXPO_PUBLIC_APPLE_SIGN_IN";
const GOOGLE = "EXPO_PUBLIC_GOOGLE_SIGN_IN";
let copy: string;

beforeEach(() => {
  copy = fs.mkdtempSync(path.join(os.tmpdir(), "release-env-"));
  for (const file of FILES) {
    fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(copy, file));
  }
});
afterEach(() => fs.rmSync(copy, { recursive: true }));

/** What the check says to a release with these settings, and none of this machine's. */
function check(...lines: string[]) {
  const settings = [
    "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_made_up",
    "EXPO_PUBLIC_API_BASE_URL=https://jiten.example.test",
    ...lines,
  ].join("\n");
  fs.writeFileSync(path.join(copy, ".env.production"), settings);
  const { status, stderr } = spawnSync(process.execPath, ["scripts/check-release-env.js"], {
    cwd: copy,
    env: { PATH: process.env.PATH, NODE_ENV: "test" },
  });
  return { passes: status === 0, says: String(stderr) };
}

it.each([
  { lines: [] },
  { lines: [`${APPLE}=1`] },
  { lines: [`${APPLE}=1`, `${GOOGLE}=1`] },
  { lines: [`${APPLE}=`, `${GOOGLE}=`] },
])("lets a release go out with $lines", ({ lines }) => {
  expect(check(...lines)).toEqual({ passes: true, says: "" });
});

it("stops one with a value that would show no button", () => {
  const { passes, says } = check(`${APPLE}=true`);
  expect(passes).toBe(false);
  expect(says).toContain(`${APPLE} must be 1`);
});

it("stops one with Google's button alone, which the app does not show", () => {
  const { passes, says } = check(`${GOOGLE}=1`);
  expect(passes).toBe(false);
  expect(says).toContain(`without ${APPLE}`);
});
