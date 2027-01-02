// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

// The script as it is, in a repository of its own that has this app's settings and packages.
const APP = path.resolve(__dirname, "..");
const TAKEN = [
  "app.config.js",
  "eas.json",
  "package.json",
  "yarn.lock",
  "assets/images",
  "patches",
  "plugins",
  "scripts/check-ota-native-deps.js",
];
const WEB_PATCH = "patches/expo-sqlite+16.0.10.patch";

// In a git hook these point to the real repository, wherever a command runs.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
) as NodeJS.ProcessEnv;

let folder: string;
let root: string;
const at = (file: string) => path.join(root, file);
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: root,
    env,
    encoding: "utf8",
  });
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true });
  fs.writeFileSync(at(file), text);
};
const edit = (file: string, from: string | RegExp, to: string) => {
  const before = fs.readFileSync(at(file), "utf8");
  const after = before.replace(from, to);
  expect(after, `${file} has no ${from}`).not.toBe(before);
  fs.writeFileSync(at(file), after);
};
const version = (build: number, ota: number) =>
  write(
    "lib/version.ts",
    `export const APP_VERSION = {\n  version: "1.0.0",\n  buildNumber: ${build},\n  otaVersion: ${ota},\n  channel: "testflight",\n};\n`,
  );
const commit = (message: string) => {
  git("add", "-A");
  git("commit", "-q", "--no-verify", "--no-gpg-sign", "-m", message);
};
const check = (...nodeOptions: string[]) => {
  const { status, stdout, stderr } = spawnSync(
    "node",
    [...nodeOptions, "scripts/check-ota-native-deps.js"],
    {
      cwd: root,
      env,
      encoding: "utf8",
    },
  );
  return { status, said: stdout + stderr };
};

beforeAll(() => {
  folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ota-check-test-")));
  root = path.join(folder, "build-6");
  for (const file of TAKEN) fs.cpSync(path.join(APP, file), at(file), { recursive: true });
  fs.symlinkSync(path.join(APP, "node_modules"), at("node_modules"));
  write(".gitignore", "node_modules\n/ios\n");
  git("init", "-q");

  // Build 5 had other versions of a package the app names and of one that only another package
  // asks for, and lacked one of each kind.
  const lock = fs.readFileSync(at("yarn.lock"), "utf8");
  for (const name of ["expo-audio", "expo-crypto"])
    edit("yarn.lock", new RegExp(`(\n"?${name}@[^\n]*\n {2}version )"[^"]+"`), '$1"1.0.0"');
  for (const name of ["expo-sharing", "expo-asset", "expo-apple-authentication"])
    edit("yarn.lock", new RegExp(`\n"?${name}@[^\n]*(\n .*)+`), "");
  version(5, 0);
  commit("chore: release Build 5 (testflight)");
  fs.writeFileSync(at("yarn.lock"), lock);
  // As happened with build 24: set, taken back, and set again after more native changes.
  version(6, 0);
  edit("app.config.js", "supportsTablet: true", "supportsTablet: false");
  commit("chore: release Build 6 (testflight)");
  version(5, 1);
  commit('Revert "chore: release Build 6 (testflight)"');
  edit("app.config.js", "supportsTablet: false", "supportsTablet: true");
  version(6, 0);
  commit("chore: release Build 6 (testflight)");
});
beforeEach(({ task }) => {
  root = path.join(folder, task.id);
  fs.cpSync(path.join(folder, "build-6"), root, { recursive: true, verbatimSymlinks: true });
});
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

it("lets an update go out with what it carries, and what no phone reads", () => {
  version(6, 7);
  commit("OTA 7");
  edit("app.config.js", "sitemap: false", "sitemap: true");
  edit("app.config.js", 'backgroundColor: "#4c3aa8"', 'backgroundColor: "#000000"');
  edit("eas.json", /("production"[^]*?"image": )"[^"]+"/, '$1"another"');
  edit("eas.json", '"node": "24.16.0"', '"node": "24.17.0"');
  edit("package.json", '"lint": "eslint ."', '"lint": "eslint . --quiet"');
  edit(WEB_PATCH, "one message at a time", "one message after another");
  write("plugins/new.test.ts", "");
  write("plugins/.DS_Store", "by looking into the folder");
  write(
    "patches/native+1.0.0.patch",
    "diff --git a/node_modules/native/android/A.kt b/node_modules/native/android/A.kt\n",
  );
  write("ios/jiten/Info.plist", "made by a build on this machine");

  expect(check()).toEqual({
    status: 0,
    said: expect.stringContaining("nothing native differs from build 6"),
  });
});

it("refuses native changes and names each", () => {
  version(5, 1);
  edit("app.config.js", "supportsTablet: true,", "supportsTablet: true, entitlements: { a: 1 },");
  edit("app.config.js", "to use the microphone", "to use a microphone");
  edit("app.config.js", "ITSAppUsesNonExemptEncryption: false,", "UIApplicationSceneManifest: {},");
  edit("app.config.js", '"expo-router",', '"expo-router", "./plugins/new",');
  edit("eas.json", /"image": "[^"]+"/, '"image": "another"');
  edit("package.json", '"libsql": true', '"libsql": false');
  edit("plugins/with-pod-deployment-target.js", '"15.1"', '"16.4"');
  write("plugins/new.js", "module.exports = (config) => config;");
  write("plugins/Read.swift", "// By a plugin, which does not import it.");
  fs.appendFileSync(at("assets/images/icon.png"), "x");
  write("modules/own/expo-module.config.json", '{ "platforms": ["apple"] }');
  write("modules/own/ios/Own.podspec", "");
  write(
    "patches/@scope+native+1.0.0.patch",
    ["ios/A.swift", "app.plugin.js", "plugin/a.js", "src/NativeA.ts", "src/a.ts"]
      .map((file) => `node_modules/@scope/native/${file}`)
      .map((file) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n`)
      .join(""),
  );

  const { status, said } = check();
  const named = said
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => / build 5( |$)/.test(line) && !line.startsWith("What is about"));

  expect(status).toBe(1);
  // The app asks whether the build has it before it loads anything of it.
  expect(said).toContain("expo-apple-authentication: not present in build 5, which test/");
  expect(named).toEqual([
    expect.stringMatching(/^expo-audio: build 5 has 1\.0\.0, about to ship /),
    expect.stringMatching(/^expo-crypto: build 5 has 1\.0\.0, about to ship /),
    expect.stringMatching(/^expo-sharing: not present in build 5 /),
    expect.stringMatching(/^expo-asset: not present in build 5 /),
    "app config: ios.entitlements.a: new since build 5",
    "app config: ios.infoPlist.ITSAppUsesNonExemptEncryption: gone since build 5",
    "app config: ios.infoPlist.NSMicrophoneUsageDescription: changed since build 5",
    "app config: ios.infoPlist.UIApplicationSceneManifest: new since build 5",
    "app config: plugins: changed since build 5",
    "assets/images/icon.png: changed since build 5",
    "eas.json: testflight.ios.image: changed since build 5",
    "modules/own/ios: new since build 5",
    "package.json: op-sqlite.libsql: changed since build 5",
    "patch of @scope/native: app.plugin.js: new since build 5",
    "patch of @scope/native: ios/A.swift: new since build 5",
    "patch of @scope/native: plugin/a.js: new since build 5",
    "patch of @scope/native: src/NativeA.ts: new since build 5",
    "plugins/Read.swift: new since build 5",
    "plugins/new.js: new since build 5",
    "plugins/with-pod-deployment-target.js: changed since build 5",
  ]);
});

it("compares with the build, not with a return to its number", () => {
  version(5, 2);
  commit("chore: set version to 5.2");
  edit("app.config.js", "supportsTablet: true,", "supportsTablet: true, entitlements: { a: 1 },");
  version(6, 1);
  commit("chore: set version to 6.1");

  expect(check()).toEqual({ status: 1, said: expect.stringContaining("ios.entitlements.a: new") });
});

it("refuses if the linked packages cannot be listed, rather than leave them out", () => {
  // What the fingerprint gives when Expo's command that lists them fails.
  write(
    "no-list.js",
    `const real = require("expo/fingerprint");
     const Module = require("module");
     const load = Module._load;
     const createFingerprintAsync = async (...args) => {
       const { sources } = await real.createFingerprintAsync(...args);
       return { sources: sources.filter(({ reasons }) => !/Autolinking/.test(reasons.join())) };
     };
     Module._load = (name, ...rest) =>
       name === "expo/fingerprint" ? { createFingerprintAsync } : load(name, ...rest);`,
  );

  expect(check("--require", "./no-list.js")).toEqual({
    status: 1,
    said: expect.stringContaining("cannot be listed"),
  });
});

it("refuses if it cannot read the app config, rather than find nothing in it", () => {
  edit("app.config.js", '"expo-router",', '"expo-router", "a-plugin-that-is-gone",');

  expect(check()).toEqual({ status: 1, said: expect.stringContaining("cannot be read") });
});

it("refuses in a clone without the whole history, where it would find the wrong commit", () => {
  const whole = root;
  root = `${whole}-shallow`;
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${whole}`, root], { env });
  fs.symlinkSync(path.join(APP, "node_modules"), at("node_modules"));

  expect(check()).toEqual({ status: 1, said: expect.stringContaining("--unshallow") });
});
