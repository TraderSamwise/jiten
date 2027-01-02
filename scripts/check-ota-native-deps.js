#!/usr/bin/env node

// An OTA ships JS only. If a native module's JS has moved since the build it is
// landing on, the JS talks to native code that isn't there — which surfaces as
// unexplained native crashes rather than anything traceable to the update.
//
// The check that matters is therefore against the NATIVE BUILD, not against
// Expo's recommended versions: a project can legitimately sit on a version the
// SDK doesn't bless, and pinning "back" to the blessed one is what breaks it.
//
// Builds are made by EAS from the committed tree (`.easignore` excludes /ios and
// /android, so EAS prebuilds), so the versions compiled into build N are the ones
// in yarn.lock at the commit that set `buildNumber: N`.
//
// The rest of what is native, the app config, config plugins, icons, patches and the build
// image, is compared with that commit too, laid out beside the tree. `@expo/fingerprint`
// reads it, but would refuse too much as it comes: a patch of files for the website alone had
// changed in 53 of the 71 updates of October to December 2026. What an update does carry, or
// only the website and the tools read, is therefore left out.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { createFingerprintAsync } = require("expo/fingerprint");

const appRoot = fs.realpathSync(path.join(__dirname, ".."));

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function fail(lines) {
  console.error("OTA native dependency check FAILED\n");
  for (const line of lines) console.error(`  ${line}`);
  process.exit(1);
}

function git(args) {
  const options = { cwd: appRoot, encoding: "utf8", maxBuffer: 2 ** 26, stdio: "pipe" };
  return execFileSync("git", args, options).trim();
}

/** Every version yarn.lock resolves for a package, which can have two, and for `name@range`. */
function lockVersions(lockfile) {
  const versions = new Map();
  const add = (key, version) => versions.set(key, (versions.get(key) ?? new Set()).add(version));
  const blocks = lockfile.split(/\n(?=\S)/);
  for (const block of blocks) {
    const header = block.split("\n")[0];
    const version = block.match(/\n {2}version "([^"]+)"/);
    if (!version) continue;
    for (const quoted of header.replace(/:$/, "").split(",")) {
      const spec = quoted.trim().replace(/^"|"$/g, "");
      add(spec, version[1]);
      add(spec.replace(/(?<=.)@.*$/, ""), version[1]);
    }
  }
  return versions;
}

/** A dependency shipping a podspec or an Expo module config contains native code. */
function isNativePackage(name) {
  const dir = path.join(appRoot, "node_modules", name);
  if (!fs.existsSync(dir)) return false;
  if (fs.existsSync(path.join(dir, "expo-module.config.json"))) return true;
  try {
    return fs.readdirSync(dir).some((entry) => entry.endsWith(".podspec"));
  } catch {
    return false;
  }
}

/**
 * Loaded only after the app has seen that the build has the native part, so that builds from before
 * can have its JavaScript. Each with the tests that hold that.
 */
const ASKED_FOR_FIRST = new Map([
  [
    "expo-apple-authentication",
    "test/build-without-apple.test.ts and test/provider-sign-in.test.tsx",
  ],
]);

const PLATFORM = "ios"; // The only one that gets updates, see eas-release.config.json.
// Settings in package.json that pods read while they are installed.
const NATIVE_KEYS = ["expo", "op-sqlite", "codegenConfig", "reanimated", "worklets"];

/** The config that only JavaScript, another platform or Expo's own commands read. */
const NOT_NATIVE_CONFIG = /^(web|android\w*|experiments|owner|extra\.(?!eas\b)[^.]+)(\.|$)/;

/** Every value in nested settings under its path, as `ios.infoPlist.AppGroup`. */
function flatten(value, at = "", into = new Map()) {
  // One entry for a list: with one per place, all after a new one would seem to differ.
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return into.set(at, JSON.stringify(value));
  if (at && !Object.keys(value).length) into.set(at, "{}");
  for (const key of Object.keys(value)) flatten(value[key], at ? `${at}.${key}` : key, into);
  return into;
}

/** Code that Metro does not bundle, or that runs while the native project is made. */
function isNativeFile(file) {
  if (/^android\//.test(file)) return false;
  if (/^(plugin\/|app\.plugin\.|expo-module\.config\.|react-native\.config\.)/.test(file))
    return true;
  // React Native generates native code from these.
  if (/(^|\/)(Native[A-Z]\w*|\w+NativeComponent)\.[jt]sx?$/.test(file)) return true;
  return !/\.([cm]?[jt]sx?|css|wasm|map|md)$/.test(file);
}

function filesIn(folder) {
  if (!fs.existsSync(folder)) return [];
  return fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== ".DS_Store")
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** What is native in a tree: its linked packages, and a name for each other part with its content. */
async function readNative(root, profile) {
  const parts = new Map();
  const linked = new Set();
  const packages = path.relative(root, fs.realpathSync(path.join(root, "node_modules")));
  const { sources } = await createFingerprintAsync(root, {
    platforms: [PLATFORM],
    silent: true,
    // The native folders are made anew on EAS. The packages are compared by version.
    ignorePaths: ["ios/**/*", "android/**/*", `${packages}/**/*`],
  });
  // It goes on without what it cannot read, and then nothing in that would differ.
  if (!sources.some(({ id }) => id === "expoConfig")) {
    throw new Error(
      `The app config in ${root} cannot be read with the packages installed here (see above). ` +
        "A config plugin that came or went since the build does that, and is a native change.",
    );
  }
  for (const id of [`expoAutolinkingConfig:${PLATFORM}`, `rncoreAutolinkingConfig:${PLATFORM}`]) {
    if (!sources.some((source) => source.id === id))
      throw new Error(`The native packages linked in ${root} cannot be listed (no ${id}).`);
  }
  for (const { id, filePath, contents, hash, reasons } of sources) {
    if (id === "expoConfig") {
      for (const [at, value] of flatten(JSON.parse(contents)))
        if (!NOT_NATIVE_CONFIG.test(at)) parts.set(`app config: ${at}`, value);
      continue;
    }
    const name = filePath?.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
    if (reasons.some((reason) => /AutolinkingIos$/.test(reason))) {
      if (name) linked.add(name);
      else if (filePath) parts.set(filePath, hash); // A native module in the app's own folders.
    } else if (
      reasons.some((reason) => /^expoConfig(Plugins|ExternalFile)$/.test(reason)) &&
      filePath &&
      !name &&
      filePath !== path.join("lib", "version.ts") // Its numbers are in the config.
    ) {
      parts.set(filePath, hash);
    }
  }

  // A plugin can read a file that it does not import, such as Swift.
  for (const file of filesIn(path.join(root, "plugins")))
    if (!/\.test\.[jt]sx?$/.test(file))
      parts.set(path.relative(root, file), fs.readFileSync(file, "base64"));

  for (const file of filesIn(path.join(root, "patches"))) {
    const [, ...changes] = `\n${fs.readFileSync(file, "utf8")}`.split("\ndiff --git ");
    for (const change of changes) {
      const [, name, inPackage] =
        change.match(/^a\/(?:.*node_modules\/)?((?:@[^/]+\/)?[^/]+)\/(\S+) b\//) ?? [];
      if (!name || isNativeFile(inPackage))
        parts.set(`patch of ${name ?? path.basename(file)}: ${inPackage ?? "?"}`, change);
    }
  }

  const packageJson = readJson(path.join(root, "package.json"));
  for (const key of NATIVE_KEYS)
    for (const [at, value] of flatten(packageJson[key] ?? {}, key))
      parts.set(`package.json: ${at}`, value);

  const { build } = readJson(path.join(root, "eas.json"));
  if (!build[profile]) throw new Error(`eas.json in ${root} has no build profile "${profile}".`);
  for (const [at, value] of flatten(build[profile][PLATFORM] ?? {}))
    parts.set(`eas.json: ${profile}.${PLATFORM}.${at}`, value);
  return { parts, linked };
}

/** The tree of a commit in a folder of its own, with the packages of this checkout. */
async function withTreeOf(commit, read) {
  // The real path, as the fingerprint names files from there, and on macOS /var is a link.
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ota-native-check-")));
  try {
    const files = path.join(folder, "tree.tar");
    git(["archive", "--output", files, commit]);
    const root = path.join(folder, "tree");
    fs.mkdirSync(root);
    execFileSync("tar", ["-xf", files, "-C", root]);
    fs.symlinkSync(path.join(appRoot, "node_modules"), path.join(root, "node_modules"));
    return await read(root);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

const VERSION_FILE = "lib/version.ts";
const numberIn = (text) => Number(text.match(/buildNumber:\s*(\d+)/)?.[1]);

/**
 * The commit a build was made from: the last of those that release it, as build 24 was set, taken
 * back and set again. `eas-release set` and a revert write the number too, but build nothing.
 */
function commitOfBuild(number) {
  const search = ["log", "-S", `buildNumber: ${number},`, "--format=%H %s", "--", VERSION_FILE];
  return git(search)
    .split("\n")
    .map((line) => line.split(/ (.*)/))
    .find(([, subject]) => subject?.startsWith(`chore: release Build ${number} `))?.[0];
}

async function main() {
  const versionFile = fs.readFileSync(path.join(appRoot, VERSION_FILE), "utf8");
  const buildNumber = numberIn(versionFile);
  if (!Number.isFinite(buildNumber)) fail(["Could not read buildNumber from lib/version.ts"]);
  const profile = versionFile.match(/channel:\s*"(\w+)"/)?.[1];
  if (!profile) fail(["Could not read channel from lib/version.ts"]);
  // Its oldest commit seems to have set everything in it, the build number too.
  if (git(["rev-parse", "--is-shallow-repository"]) === "true")
    fail(["This clone has only a part of the history. Run `git fetch --unshallow` first."]);

  const releaseCommit = commitOfBuild(buildNumber);
  if (!releaseCommit) {
    fail([
      `No commit "chore: release Build ${buildNumber} …" sets that number in lib/version.ts.`,
      "An OTA can only be verified against a build that was cut from a commit.",
      "Cut the native build first, or correct lib/version.ts.",
    ]);
  }

  const buildLock = lockVersions(git(["show", `${releaseCommit}:yarn.lock`]));
  const packageJson = readJson(path.join(appRoot, "package.json"));
  const drift = [];
  const now = await readNative(appRoot, profile);
  const built = await withTreeOf(releaseCommit, (root) => readNative(root, profile));
  const asked = JSON.parse(git(["show", `${releaseCommit}:package.json`])).dependencies ?? {};

  // Also those that only another package asks for, such as expo-crypto.
  const native = Object.keys(packageJson.dependencies ?? {}).filter(isNativePackage);
  for (const name of new Set([...native, ...now.linked])) {
    const installedPath = path.join(appRoot, "node_modules", name, "package.json");
    if (!fs.existsSync(installedPath)) continue;
    const installed = readJson(installedPath).version;

    const inBuild = buildLock.get(`${name}@${asked[name]}`) ?? buildLock.get(name);
    if (!inBuild && ASKED_FOR_FIRST.has(name)) {
      const tests = ASKED_FOR_FIRST.get(name);
      console.log(`${name}: not present in build ${buildNumber}, which ${tests} allow for`);
      continue;
    }
    if (!inBuild) {
      drift.push(
        `${name}: not present in build ${buildNumber} — it has no native code on the device`,
      );
      continue;
    }
    if (!inBuild.has(installed)) {
      drift.push(
        `${name}: build ${buildNumber} has ${[...inBuild].join(", ")}, about to ship ${installed}`,
      );
    }
  }

  for (const name of [...new Set([...built.parts.keys(), ...now.parts.keys()])].sort()) {
    if (built.parts.get(name) === now.parts.get(name)) continue;
    const how = !built.parts.has(name)
      ? "new since"
      : !now.parts.has(name)
        ? "gone since"
        : "changed since";
    drift.push(`${name}: ${how} build ${buildNumber}`);
  }

  if (drift.length) {
    fail([
      `What is about to be shipped does not match the native code in build ${buildNumber}`,
      `(build commit ${releaseCommit.slice(0, 8)}):`,
      "",
      ...drift,
      "",
      "An OTA cannot carry native code. Either restore these to what the build has,",
      "or cut a new native build so the two sides match.",
    ]);
  }

  console.log(
    `OTA native dependency check passed — nothing native differs from build ${buildNumber} (${releaseCommit.slice(0, 8)})`,
  );
}

main().catch((error) => fail([error.message]));
