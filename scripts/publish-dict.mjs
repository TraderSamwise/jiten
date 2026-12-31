/**
 * Publishes the dictionary files of assets/ that have a new version to the release on
 * TraderSamwise/jiten-data, in the place of those that are there.
 *
 * The manifest goes last, once the app's own address has every file as it is here. An app that
 * reads a new version and is given the old file keeps that one as the new version for good.
 *
 * Usage: yarn publish:dict
 */
import Database from "better-sqlite3";
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";

const REPO = "TraderSamwise/jiten-data";
const TAG = "v1";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const at = (file) => path.join(ROOT, "assets", file);
const MANIFEST = "dict-manifest.json";
/** GitHub can take minutes to hand out a file that has just been replaced. */
const ATTEMPTS = 36;
const PAUSE_MS = 5000;

/** What a manifest without a version of it means: `FIRST_AUDIO_VERSION` in the app. */
const FIRST_AUDIO_VERSION = 23;
/** Each with where the manifest has its version and its size. */
const FILES = [
  { file: "dictionary.db", name: "base", of: (m) => [m.version, m.sizeBytes] },
  { file: "dictionary-mini.db", name: "base", of: (m) => [m.version, m.miniSizeBytes] },
  {
    file: "dictionary-audio.db",
    name: "audio",
    of: (m) => [m.audioVersion ?? FIRST_AUDIO_VERSION, m.audioSizeBytes],
  },
  ...["strokes", "extended", "course"].map((name) => ({
    file: `dictionary-${name}.db`,
    name,
    of: (m) => [m[name]?.version, m[name]?.sizeBytes],
  })),
];

const takePublished = (file) =>
  `Take the published one: gh release download ${TAG} --repo ${REPO} --dir assets --pattern ${file} --clobber`;

/** Of what the person who publishes can put right. */
class Refusal extends Error {}

function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(at(MANIFEST), "utf8")) ?? {};
  } catch (err) {
    throw new Refusal(`${MANIFEST} cannot be read: ${err.message}`);
  }
}

/** The oldest dictionary that the app opens. One from `yarn build:db` alone is below it. */
function baseVersion() {
  const source = fs.readFileSync(path.join(ROOT, "db/dict-version.ts"), "utf8");
  return Number(/^export const DICT_BASE_VERSION = (\d+);$/m.exec(source)[1]);
}

/** Of a build without GOOGLE_TTS_API_KEY that found no file to keep. */
function requireAudio() {
  const file = "dictionary-audio.db";
  let db, wrong;
  try {
    db = new Database(at(file), { readonly: true });
    if (!db.prepare("SELECT 1 FROM word_audio LIMIT 1").get()) wrong = "has no audio in it";
  } catch (err) {
    wrong = `cannot be read (${err.message})`;
  } finally {
    db?.close();
  }
  if (wrong) throw new Refusal(`${file} ${wrong}. ${takePublished(file)}`);
}

/** The manifest, if it speaks of every file as it is here. */
function requireWholeSet() {
  const missing = FILES.filter(({ file }) => !fs.existsSync(at(file)));
  if (missing.length > 0)
    throw new Refusal(
      missing
        .map(({ file, name }) =>
          name === "course"
            ? `${file} is missing. Make it: yarn build:course`
            : `${file} is missing. ${takePublished(file)}`,
        )
        .join("\n"),
    );
  const manifest = readManifest();
  const unversioned = FILES.filter(({ of }) => !Number.isInteger(of(manifest)[0]));
  if (unversioned.length > 0) {
    const names = [...new Set(unversioned.map(({ name }) => name))].join(", ");
    throw new Refusal(
      `${MANIFEST} has no version for: ${names}\nRestore each, with the version and the size of the file being published.`,
    );
  }
  if (manifest.version < baseVersion())
    throw new Refusal(
      `The dictionary is v${manifest.version}, and the app needs v${baseVersion()}. Run yarn migrate:dict.`,
    );
  for (const { file, of } of FILES) {
    const { size } = fs.statSync(at(file));
    if (of(manifest)[1] !== size)
      throw new Refusal(`${file} has ${size} bytes, and ${MANIFEST} says ${of(manifest)[1]}.`);
  }
  requireAudio();
  return manifest;
}

/** Where the released app looks, which need not be GitHub itself. */
function addressOfTheApp() {
  const settings = path.join(ROOT, ".env.production");
  const line = /^\s*EXPO_PUBLIC_DICT_MANIFEST_URL\s*=\s*["']?([^"'\s]+)/m;
  const url = fs.existsSync(settings) && line.exec(fs.readFileSync(settings, "utf8"))?.[1];
  if (!url)
    throw new Refusal(
      "The files are compared where the app gets them, and .env.production does not name EXPO_PUBLIC_DICT_MANIFEST_URL.",
    );
  return url.replace(/\/[^/]+$/, "");
}

async function hashOf(chunks) {
  const hash = createHash("sha256");
  for await (const chunk of chunks) hash.update(chunk);
  return hash.digest("hex");
}

const ANOTHER = "it is another file";
const NOT_THERE = "the answer is 404";

/** What is wrong with the file that the address gives out, or null. */
async function whatDiffers(url, expected) {
  try {
    const answer = await fetch(url, { cache: "no-store" });
    if (!answer.ok) return `the answer is ${answer.status}`;
    return (await hashOf(answer.body)) === expected ? null : ANOTHER;
  } catch (err) {
    return `no answer (${err.cause?.message ?? err.message})`;
  }
}

const hashOfOwn = (file) => hashOf(fs.createReadStream(at(file)));

async function publishedManifest(address) {
  const url = `${address}/${MANIFEST}`;
  const answer = await fetch(url, { cache: "no-store" }).catch((err) => {
    throw new Refusal(`${url} does not answer (${err.cause?.message ?? err.message}).`);
  });
  // As an upload that broke off leaves it.
  if (answer.status === 404) {
    console.log(`  No ${MANIFEST} there, so the versions are not compared with it.`);
    return {};
  }
  if (!answer.ok) throw new Refusal(`${url} answers with ${answer.status}.`);
  return answer.json().catch(() => {
    throw new Refusal(`${url} is not a manifest.`);
  });
}

/** Those with a new version. Whatever has none must be what every app has already. */
async function filesToUpload(address, manifest) {
  const published = await publishedManifest(address);
  const files = [];
  for (const { file, name, of } of FILES) {
    const [[version], [before]] = [of(manifest), of(published)];
    // Apps from before the audio had its own version stored the dictionary's with it.
    const taken = name === "audio" ? Math.max(before, published.version ?? 0) : before;
    if (version < before)
      throw new Refusal(`${file} is v${version}, and v${before} is published. No app goes back.`);
    if (version > before && version <= taken)
      throw new Refusal(
        `${file} is v${version}, and some apps have it as v${taken}. Raise it above.`,
      );
    if (version === before) {
      const wrong = await whatDiffers(`${address}/${file}`, await hashOfOwn(file));
      if (wrong === ANOTHER)
        throw new Refusal(
          `${file} is not the published one, though both are v${version}, so no app would fetch it. Give it a version above v${taken} in ${MANIFEST}, or take the published one.`,
        );
      if (wrong && wrong !== NOT_THERE) throw new Refusal(`${address}/${file}: ${wrong}.`);
      if (!wrong) {
        console.log(`  = ${file}, v${version} as before`);
        continue;
      }
    }
    files.push(file);
  }
  if (files.length === 0) throw new Refusal("Every file is published already.");
  return files;
}

async function requirePublished(address, file) {
  const expected = await hashOfOwn(file);
  for (let attempt = 1; ; attempt++) {
    const wrong = await whatDiffers(`${address}/${file}`, expected);
    if (!wrong) return console.log(`  ✓ ${file}`);
    if (attempt === ATTEMPTS)
      throw new Refusal(`${address}/${file} is not what was uploaded: ${wrong}.`);
    console.log(`  (${attempt}/${ATTEMPTS}) ${file}: ${wrong}`);
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
}

function upload(files) {
  const args = ["release", "upload", TAG, ...files.map(at), "--repo", REPO, "--clobber"];
  const { status, error } = spawnSync("gh", args, { stdio: "inherit" });
  if (status !== 0)
    throw new Refusal(`The upload failed: ${error?.message ?? `gh ended with ${status}`}.`);
}

let consequence = "Nothing was uploaded.";
try {
  const manifest = requireWholeSet();
  const address = addressOfTheApp();
  console.log(`Comparing with what is published at ${address}...`);
  const data = await filesToUpload(address, manifest);
  console.log(`Uploading to ${REPO} release ${TAG}: ${data.join(", ")}`);
  consequence =
    "The manifest was not uploaded, so no app takes a new version yet. Put it right, and run this again.";
  upload(data);
  console.log("Comparing them there...");
  for (const file of data) await requirePublished(address, file);
  console.log("Uploading the manifest...");
  consequence = "Every other file is in its place. Run this again.";
  upload([MANIFEST]);
  await requirePublished(address, MANIFEST);
  console.log("✅ Published. Apps take the new versions from now on.");
} catch (err) {
  if (!(err instanceof Refusal)) throw err;
  console.log(`\n❌ ${err.message}\n${consequence}`);
  process.exitCode = 1;
}
