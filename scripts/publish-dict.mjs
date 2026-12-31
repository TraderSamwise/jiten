/**
 * Publishes the dictionary files of assets/ to the release on TraderSamwise/jiten-data, in the
 * place of those that are there.
 *
 * The manifest goes last, once the app's own address has every file as it is here. An app that
 * reads a new version and is given the old file keeps that one as the new version for good.
 *
 * Usage: yarn publish:dict
 */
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

/**
 * Each with where the manifest has its version and its size. Audio needs no version: without one
 * it is the first there was, `FIRST_AUDIO_VERSION` in the app.
 */
const FILES = [
  { file: "dictionary.db", name: "base", of: (m) => [m.version, m.sizeBytes] },
  { file: "dictionary-mini.db", name: "base", of: (m) => [m.version, m.miniSizeBytes] },
  {
    file: "dictionary-audio.db",
    name: "audio",
    of: (m) => [m.audioVersion ?? 0, m.audioSizeBytes],
  },
  ...["strokes", "extended", "course"].map((name) => ({
    file: `dictionary-${name}.db`,
    name,
    of: (m) => [m[name]?.version, m[name]?.sizeBytes],
  })),
];

/** Of what the person who publishes can put right. */
class Refusal extends Error {}

function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(at(MANIFEST), "utf8")) ?? {};
  } catch (err) {
    throw new Refusal(`${MANIFEST} cannot be read: ${err.message}`);
  }
}

function requireWholeSet() {
  const missing = FILES.filter(({ file }) => !fs.existsSync(at(file)));
  if (missing.length > 0)
    throw new Refusal(
      missing
        .map(({ file, name }) =>
          name === "course"
            ? `${file} is missing. Make it: yarn build:course`
            : `${file} is missing. Take the published one: gh release download ${TAG} --repo ${REPO} --dir assets --pattern ${file}`,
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
  for (const { file, of } of FILES) {
    const { size } = fs.statSync(at(file));
    if (of(manifest)[1] !== size)
      throw new Refusal(`${file} has ${size} bytes, and ${MANIFEST} says ${of(manifest)[1]}.`);
  }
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

/** What is wrong with the file that the address gives out, or null. */
async function whatDiffers(url, expected) {
  try {
    const answer = await fetch(url, { cache: "no-store" });
    if (!answer.ok) return `the answer is ${answer.status}`;
    return (await hashOf(answer.body)) === expected ? null : "it is another file";
  } catch (err) {
    return `no answer (${err.cause?.message ?? err.message})`;
  }
}

async function requirePublished(address, file) {
  const expected = await hashOf(fs.createReadStream(at(file)));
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
  requireWholeSet();
  const address = addressOfTheApp();
  const data = FILES.map(({ file }) => file);
  console.log(`Uploading ${data.length} files to ${REPO} release ${TAG}...`);
  consequence =
    "The manifest was not uploaded, so no app takes a new version yet. Put it right, and run this again.";
  upload(data);
  console.log(`Comparing them at ${address}...`);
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
