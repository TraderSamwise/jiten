/** The check before an update or a build for phones: which address of the dictionary it lets through. */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_DICT_MANIFEST_URL } from "@/lib/envRuntime";

const ROOT = path.resolve(__dirname, "..");
const KEY = "EXPO_PUBLIC_DICT_MANIFEST_URL";
const WEBSITE = "https://dict.jiten.tokyo/dict-manifest.json";
const PHONES = /^EXPO_PUBLIC_DICT_MANIFEST_URL=(.+)$/m.exec(
  readFileSync(path.join(ROOT, ".env.example"), "utf8"),
)![1];
const REQUIRED = "EXPO_PUBLIC_API_BASE_URL=https://x.test\nEXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk\n";

/** The script with what it reads of the repository, and settings of the test's own. */
let folder: string;
const write = (file: string, text: string) => writeFileSync(path.join(folder, file), text);
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "release-env-"));
  for (const file of [
    "scripts/check-release-env.js",
    "lib/envContract.js",
    "lib/envRuntime.ts",
    "environment.d.ts",
    "eas.json",
  ])
    cpSync(path.join(ROOT, file), path.join(folder, file));
  write(".env.production", REQUIRED);
});
afterEach(() => rmSync(folder, { recursive: true }));

function check(target: string, shell: Record<string, string> = {}) {
  const { status, stderr } = spawnSync(
    process.execPath,
    ["scripts/check-release-env.js", target],
    // Without the settings of whoever runs the test.
    { cwd: folder, encoding: "utf8", env: { NODE_ENV: "test", ...shell } },
  );
  return { isLetThrough: status === 0, stderr };
}

describe.each(["testflight", "production"])("for %s", (target) => {
  it("lets the address for phones through, and none, as the app has its own then", () => {
    expect(check(target)).toEqual({ isLetThrough: true, stderr: "" });
    write(".env.production", `${REQUIRED}${KEY}=${PHONES}\n`);
    // For development, and not taken then.
    write(".env", `${KEY}=${WEBSITE}\n`);
    expect(check(target)).toEqual({ isLetThrough: true, stderr: "" });
  });

  it.each<[string, () => Record<string, string> | void]>([
    [".env.production", () => write(".env.production", `${REQUIRED}${KEY}=${WEBSITE}\n`)],
    [
      ".env.production",
      () => write(".env.production", `${REQUIRED}${KEY}="HTTPS://DICT.JITEN.TOKYO/x.json"\n`),
    ],
    [".env.production", () => write(".env.production", `${REQUIRED}export ${KEY}=${WEBSITE}\n`)],
    [".env.local", () => write(".env.local", `${KEY}=${WEBSITE}\n`)],
    [".env.production.local", () => write(".env.production.local", `${KEY}=${WEBSITE}\n`)],
    [".env", () => write(".env", `${KEY}=${WEBSITE}\n`)],
    ["the shell", () => ({ [KEY]: WEBSITE })],
    [
      `eas.json build.${target}.env`,
      () => write("eas.json", JSON.stringify({ build: { [target]: { env: { [KEY]: WEBSITE } } } })),
    ],
  ])("refuses the website's in %s, and says why", (place, put) => {
    const { isLetThrough, stderr } = check(target, put() ?? {});
    expect(isLetThrough).toBe(false);
    expect(stderr).toContain(`${KEY} in ${place} is the website's.`);
    expect(stderr).toContain("in parts, which a phone cannot put together");
  });
});

it("is in nothing that the repository runs for the website, whose address it would refuse", () => {
  const read = (file: string) => JSON.parse(readFileSync(path.join(ROOT, file), "utf8"));
  const { buildCommand = "", installCommand } = read("vercel.json");
  const { postinstall, prepare, "vercel-build": build = "" } = read("package.json").scripts;
  for (const command of [buildCommand, installCommand, postinstall, prepare, build])
    expect(command).not.toMatch(/check:env|check-release-env|eas-release/);
});

it("has the address for phones where there is no setting", () => {
  expect(DEFAULT_DICT_MANIFEST_URL).toBe(PHONES);
});

describe("the buttons of Apple and Google", () => {
  const APPLE = "EXPO_PUBLIC_APPLE_SIGN_IN";
  const GOOGLE = "EXPO_PUBLIC_GOOGLE_SIGN_IN";
  const checkWith = (...lines: string[]) => {
    write(".env.production", `${REQUIRED}${lines.join("\n")}\n`);
    return check("testflight");
  };

  it.each([
    { lines: [`${APPLE}=1`] },
    { lines: [`${APPLE}=1`, `${GOOGLE}=1`] },
    { lines: [`${APPLE}=`, `${GOOGLE}=`] },
  ])("lets a release go out with $lines", ({ lines }) => {
    expect(checkWith(...lines)).toEqual({ isLetThrough: true, stderr: "" });
  });

  it("stops one with a value that would show no button", () => {
    const { isLetThrough, stderr } = checkWith(`${APPLE}=true`);
    expect(isLetThrough).toBe(false);
    expect(stderr).toContain(`${APPLE} must be 1`);
  });

  it("stops one with Google's button alone, which the app does not show", () => {
    const { isLetThrough, stderr } = checkWith(`${GOOGLE}=1`);
    expect(isLetThrough).toBe(false);
    expect(stderr).toContain(`without ${APPLE}`);
  });
});
