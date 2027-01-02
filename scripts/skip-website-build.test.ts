/** What Vercel builds of the website: only master, and only if something changed that is in it. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import vercel from "@/vercel.json";

const ROOT = path.resolve(__dirname, "..");
const SKIPS = 0;
const BUILDS = 1;

let repo: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
    cwd: repo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const commit = (...files: string[]) => {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), `${Math.random()}`);
  }
  git("add", "--all");
  git("commit", "--quiet", "--no-verify", "--message", "x");
  return git("rev-parse", "HEAD");
};
/** As Vercel runs it, in the root of the repository. */
const answer = (env: Record<string, string | undefined>) => {
  const command = vercel.ignoreCommand.replace("scripts/", `${ROOT}/scripts/`);
  const { PATH = "" } = process.env;
  return spawnSync("sh", ["-c", command], { cwd: repo, env: { PATH, ...env } as never }).status;
};
const onMaster = (since: string) =>
  answer({ VERCEL_ENV: "production", VERCEL_GIT_PREVIOUS_SHA: since });

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), "skip-website-build-"));
  git("init", "--quiet");
  commit("lib/a.ts", "docs/A.md", "public/privacy.html");
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe("on master", () => {
  it.each([
    "docs/ARCHITECTURE.md",
    "docs/picture.png",
    "README.md",
    "data/README.md",
    "test/reader.ts",
    "test/corpus/bocchan.txt",
    "__mocks__/expo-sqlite.ts",
    "lib/a.test.ts",
    "components/A.test.tsx",
    ".github/workflows/ci.yml",
  ])("skips a change of %s alone", (file) => {
    const since = git("rev-parse", "HEAD");
    commit(file);
    expect(onMaster(since)).toBe(SKIPS);
  });

  it.each([
    "lib/a.ts",
    "app/(tabs)/settings.tsx",
    "package.json",
    "yarn.lock",
    "vercel.json",
    "patches/a.patch",
    "lib/docs/a.ts",
    "public/privacy.html",
    "public/a.md",
    "api/a.test.ts",
    "server/a.test.ts",
    "packages/reader-webview/README.md",
  ])("builds after a change of %s, also among others", (file) => {
    const since = git("rev-parse", "HEAD");
    commit(file, "docs/B.md");
    expect(onMaster(since)).toBe(BUILDS);
  });

  it("looks at all that came since the last deployment, and not at the last commit alone", () => {
    const since = git("rev-parse", "HEAD");
    commit("lib/a.ts");
    commit("docs/A.md");
    expect(onMaster(since)).toBe(BUILDS);
  });

  it("builds if a file of the website is gone, or is now in docs", () => {
    commit("lib/old.ts");
    const since = git("rev-parse", "HEAD");
    git("mv", "lib/old.ts", "docs/old.ts");
    commit();
    expect(onMaster(since)).toBe(BUILDS);
  });

  it("builds without a last deployment, or if the clone does not have its commit", () => {
    expect(answer({ VERCEL_ENV: "production" })).toBe(BUILDS);
    expect(onMaster("")).toBe(BUILDS);
    expect(onMaster("0123456789012345678901234567890123456789")).toBe(BUILDS);
  });
});

it("skips every other build, whatever changed", () => {
  const since = git("rev-parse", "HEAD");
  commit("lib/a.ts");
  for (const VERCEL_ENV of ["preview", "development", "staging"])
    expect(answer({ VERCEL_ENV, VERCEL_GIT_PREVIOUS_SHA: since })).toBe(SKIPS);
  expect(answer({ VERCEL_ENV: "preview" })).toBe(SKIPS);
  // Should Vercel not say what kind of build it is there either.
  for (const VERCEL_GIT_COMMIT_REF of ["fix/abc", "masters"])
    for (const kind of [{}, { VERCEL_ENV: "" }])
      expect(answer({ ...kind, VERCEL_GIT_COMMIT_REF })).toBe(SKIPS);
});

/** What it does for production at this step, seen on 1 January 2027. */
it.each([
  ["is empty", { VERCEL_ENV: "" }],
  ["is empty, and the branch is named", { VERCEL_ENV: "", VERCEL_GIT_COMMIT_REF: "master" }],
  ["is empty, and so is the branch", { VERCEL_ENV: "", VERCEL_GIT_COMMIT_REF: "" }],
  ["is not there", {}],
])("goes by what changed on master if the kind of build %s", (_, env) => {
  const first = git("rev-parse", "HEAD");
  commit("lib/a.ts");
  expect(answer({ ...env, VERCEL_GIT_PREVIOUS_SHA: first })).toBe(BUILDS);
  const second = git("rev-parse", "HEAD");
  commit("docs/A.md");
  expect(answer({ ...env, VERCEL_GIT_PREVIOUS_SHA: second })).toBe(SKIPS);
});
