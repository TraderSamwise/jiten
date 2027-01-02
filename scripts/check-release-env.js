#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const envProductionPath = path.join(root, ".env.production");
const envLocalPath = path.join(root, ".env.local");
const easJsonPath = path.join(root, "eas.json");
const envTypesPath = path.join(root, "environment.d.ts");
const envRuntimePath = path.join(root, "lib", "envRuntime.ts");
const { requiredReleaseEnvKeys, allKnownEnvKeys } = require("../lib/envContract");

/** Where the website has its dictionary: in parts, which only a browser puts together. */
const WEBSITE_DICT_HOST = /\bdict\.jiten\.tokyo\b/i;

const target = process.argv[2] || "production";
const profile = target === "production" ? "production" : "testflight";

function parseEnvFile(content) {
  const values = {};
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).replace(/^export\s+/, "");
    values[key.trim()] = line.slice(eqIndex + 1).trim();
  }
  return values;
}

function collectFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath));
    } else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function collectSourceFiles() {
  const roots = ["app", "components", "db", "lib", "packages", "scripts"].map((item) =>
    path.join(root, item),
  );
  return roots.flatMap(collectFiles).filter((file) => !file.endsWith("envContract.js"));
}

function isTestFile(file) {
  const normalized = file.split(path.sep).join("/");
  return (
    /\/__tests__\//.test(normalized) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path.basename(file))
  );
}

function findUsedPublicEnvKeys() {
  const keys = new Set();
  const pattern = /process\.env\.(EXPO_PUBLIC_[A-Z0-9_]+)/g;

  for (const file of collectSourceFiles()) {
    const content = fs.readFileSync(file, "utf8");
    let match;
    while ((match = pattern.exec(content))) keys.add(match[1]);
  }

  return [...keys].sort();
}

function findDisallowedDirectEnvReads() {
  const directReads = [];
  const pattern = /process\.env\.(EXPO_PUBLIC_[A-Z0-9_]+)/g;

  for (const file of collectSourceFiles()) {
    if (file === envRuntimePath) continue;
    if (isTestFile(file)) continue;
    fs.readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        pattern.lastIndex = 0;
        if (pattern.test(line)) {
          directReads.push(`${path.relative(root, file)}:${index + 1}`);
        }
      });
  }

  return directReads;
}

function findDeclaredPublicEnvKeys() {
  if (!fs.existsSync(envTypesPath)) return [];
  const keys = new Set();
  const pattern = /\b(EXPO_PUBLIC_[A-Z0-9_]+)\??:/g;
  const content = fs.readFileSync(envTypesPath, "utf8");
  let match;
  while ((match = pattern.exec(content))) keys.add(match[1]);
  return [...keys].sort();
}

function readEnvFile(envFilePath) {
  if (!fs.existsSync(envFilePath)) return {};
  return parseEnvFile(fs.readFileSync(envFilePath, "utf8"));
}

if (!fs.existsSync(easJsonPath)) {
  console.error("Missing eas.json");
  process.exit(1);
}

// The only settings file a cloud build receives, so a plain .env cannot stand in for it.
const releaseEnv = readEnvFile(envProductionPath);
const localEnv = readEnvFile(envLocalPath);
const effectiveReleaseEnv = { ...releaseEnv, ...localEnv, ...process.env };
const easJson = JSON.parse(fs.readFileSync(easJsonPath, "utf8"));
const easEnv = easJson?.build?.[profile]?.env || {};
const usedKeys = findUsedPublicEnvKeys();
const declaredKeys = findDeclaredPublicEnvKeys();
const releaseFileKeys = Object.keys(releaseEnv).filter((key) => key.startsWith("EXPO_PUBLIC_"));
const easPublicKeys = Object.keys(easEnv).filter((key) => key.startsWith("EXPO_PUBLIC_"));
const knownKeys = new Set(allKnownEnvKeys);
const errors = [];

for (const key of [...usedKeys, ...declaredKeys, ...releaseFileKeys, ...easPublicKeys]) {
  if (!knownKeys.has(key)) {
    errors.push(
      `${key} is used, declared, or present in release env but missing from lib/envContract.js`,
    );
  }
}

for (const key of allKnownEnvKeys) {
  if (!declaredKeys.includes(key)) {
    errors.push(`${key} is classified in envContract.js but missing from environment.d.ts`);
  }
}

for (const location of findDisallowedDirectEnvReads()) {
  errors.push(`${location} reads process.env.EXPO_PUBLIC_* directly; use lib/env.ts instead`);
}

for (const key of requiredReleaseEnvKeys) {
  if (!releaseEnv[key]) {
    errors.push(`${path.relative(root, envProductionPath)} missing ${key}`);
  }
  if (!effectiveReleaseEnv[key]) {
    const localHint =
      Object.prototype.hasOwnProperty.call(localEnv, key) && !localEnv[key]
        ? `; ${path.relative(root, envLocalPath)} clears it`
        : "";
    errors.push(`effective release env missing ${key}${localHint}`);
  }
  if (
    Object.prototype.hasOwnProperty.call(localEnv, key) &&
    !process.env[key] &&
    localEnv[key] !== releaseEnv[key]
  ) {
    errors.push(`${path.relative(root, envLocalPath)} overrides release key ${key}`);
  }
}

const signInKeys = ["EXPO_PUBLIC_APPLE_SIGN_IN", "EXPO_PUBLIC_GOOGLE_SIGN_IN"];
for (const key of signInKeys) {
  const value = effectiveReleaseEnv[key];
  if (value && value !== "1") errors.push(`${key} must be 1, or absent for no button`);
}
const [hasApple, hasGoogle] = signInKeys.map((key) => effectiveReleaseEnv[key] === "1");
if (hasGoogle && !hasApple) {
  errors.push(
    "EXPO_PUBLIC_GOOGLE_SIGN_IN shows no button in the app without EXPO_PUBLIC_APPLE_SIGN_IN, as the App Store wants both",
  );
}

for (const key of easPublicKeys) {
  if (releaseEnv[key] && releaseEnv[key] !== easEnv[key]) {
    errors.push(
      `${key} differs between ${path.relative(root, envProductionPath)} and eas.json build.${profile}.env`,
    );
  }
}

const manifestKey = "EXPO_PUBLIC_DICT_MANIFEST_URL";
const inFile = (file) => [file, readEnvFile(path.join(root, file))];
for (const [place, settings] of [
  [path.relative(root, envProductionPath), releaseEnv],
  [path.relative(root, envLocalPath), localEnv],
  // Expo takes this one before all others, and .env, which is for development, if none has it.
  inFile(".env.production.local"),
  ...(releaseEnv[manifestKey] ? [] : [inFile(".env")]),
  ["the shell", process.env],
  [`eas.json build.${profile}.env`, easEnv],
]) {
  if (WEBSITE_DICT_HOST.test(settings[manifestKey] ?? "")) {
    errors.push(
      `${manifestKey} in ${place} is the website's. Its files come in parts, which a phone cannot put together, so it would get no dictionary. Phones need the address in .env.example`,
    );
  }
}

if (errors.length) {
  console.error(`Release env check failed for profile '${profile}'`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(`Release env check passed for profile '${profile}'`);
