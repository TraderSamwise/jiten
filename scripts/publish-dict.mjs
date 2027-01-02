/**
 * Publishes the dictionary files of assets/ that have a new version to the release on
 * TraderSamwise/jiten-data, in the place of those that are there, and the same files, in parts,
 * to the website's own host.
 *
 * The manifest goes last, once the app's own address has every file as it is here. An app that
 * reads a new version and is given the old file keeps that one as the new version for good.
 * The website's host takes its files and its manifest at once.
 *
 * Usage: yarn publish:dict
 */
import Database from "better-sqlite3";
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import { lookup } from "dns/promises";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import {
  addressIn,
  ask,
  AT_ONCE,
  AUDIO_PACKS,
  deploy,
  layOut,
  packsIn,
  partAddresses,
  Refusal,
  requireAccess,
  TRIES,
  WEBSITE,
  websiteManifest,
} from "./website-files.mjs";

const REPO = "TraderSamwise/jiten-data";
const TAG = "v1";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const at = (file) => path.join(ROOT, "assets", file);
const MANIFEST = "dict-manifest.json";
/** GitHub can take minutes to hand out a file that has just been replaced. */
const ATTEMPTS = 36;
const PAUSE_MS = 5000;
/** 35 minutes: resolvers remember for 30 that there was no such name, as before the first time. */
const NAME_ATTEMPTS = 420;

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

/** Under names of their own: the usual ones are often there for another account. */
async function cloudflareAccess() {
  const access = {
    token: process.env.JITEN_CLOUDFLARE_API_TOKEN,
    account: process.env.JITEN_CLOUDFLARE_ACCOUNT_ID,
  };
  if (!access.token || !access.account)
    throw new Refusal(
      "The website's host needs JITEN_CLOUDFLARE_API_TOKEN and JITEN_CLOUDFLARE_ACCOUNT_ID.",
    );
  if (spawnSync("wrangler", ["--version"]).status !== 0)
    throw new Refusal("The website's host needs wrangler, which does not run here.");
  await requireAccess(access);
  return access;
}

async function hashOf(chunks) {
  const hash = createHash("sha256");
  for await (const chunk of chunks) hash.update(chunk);
  return hash.digest("hex");
}

const ANOTHER = "it is another file";
const NOT_THERE = "the answer is 404";

/**
 * What an address gives out. A page of another site reads it only with the header. The whole
 * answer, not its body alone: Node ends a body that nobody reads yet once its answer is let go.
 */
async function answerOf(url, isForPages, signal) {
  const answer = await fetch(url, { cache: "no-store", signal });
  if (!answer.ok) throw new Error(`the answer is ${answer.status}`);
  if (isForPages && answer.headers.get("access-control-allow-origin") !== "*")
    throw new Error("a page could not read it");
  return answer;
}

/** The same read whole, and given up only at the third failure, which says of which address it is. */
async function answerAskedAgain(url, isForPages, signal) {
  for (let left = TRIES - 1; ; left--) {
    try {
      const answer = await answerOf(url, isForPages, signal);
      const chunks = [];
      for await (const chunk of answer.body) chunks.push(chunk);
      return { body: chunks };
    } catch (err) {
      if (left === 0 || signal.aborted) throw Object.assign(err, { url });
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

/** Joins what the addresses give out. */
async function* bodiesOf(urls, isForPages, request) {
  const ahead = urls.length > AT_ONCE ? AT_ONCE : 1;
  const answers = [];
  const rest = new AbortController();
  try {
    for (let i = 0; i < urls.length; i++) {
      while (answers.length < ahead && i + answers.length < urls.length) {
        const answer = request(urls[i + answers.length], isForPages, rest.signal);
        // Its failure counts when its turn comes, and would end the script before that.
        answer.catch(() => {});
        answers.push(answer);
      }
      const answer = await answers.shift();
      yield* answer.body;
    }
  } finally {
    rest.abort();
  }
}

/** What is wrong with the file that the addresses give out, one after the other, or null. */
async function whatDiffers(urls, expected, isForPages = false, request = answerOf) {
  try {
    return (await hashOf(bodiesOf(urls, isForPages, request))) === expected ? null : ANOTHER;
  } catch (err) {
    const wrong = err.cause ? `no answer (${err.cause.message})` : err.message;
    return err.url ? `${err.url}: ${wrong}` : wrong;
  }
}

/** Of every file and of the manifest, as they are here, and of the packs that are made of them. */
async function hashOwnFiles() {
  const hashes = new Map([[AUDIO_PACKS, await hashOf(packsIn(path.join(ROOT, "assets")))]]);
  for (const file of [...FILES.map(({ file }) => file), MANIFEST])
    hashes.set(file, await hashOf(fs.createReadStream(at(file))));
  return hashes;
}

/** As text, or null if there is none. */
async function manifestAt(address) {
  const url = `${address}/${MANIFEST}`;
  const bytes = await ask(url, { cache: "no-store" });
  if (!bytes) return null;
  const text = new TextDecoder().decode(bytes);
  try {
    JSON.parse(text);
  } catch {
    throw new Refusal(`${url} is not a manifest.`);
  }
  return text;
}

async function publishedManifest(address) {
  const text = await manifestAt(address);
  // As an upload that broke off leaves it.
  if (!text) console.log(`  No ${MANIFEST} there, so the versions are not compared with it.`);
  return JSON.parse(text ?? "{}");
}

/** The highest version that an app can have of a file. */
const takenVersion = ({ name, of }, published) =>
  // Apps from before the audio had its own version stored the dictionary's with it.
  name === "audio" ? Math.max(of(published)[0], published.version ?? 0) : of(published)[0];

/** Whether it has a new version. Throws if some apps would never take it. */
function isNewer(entry, manifest, published) {
  const { file, of } = entry;
  const [[version], [before]] = [of(manifest), of(published)];
  const taken = takenVersion(entry, published);
  if (version < before)
    throw new Refusal(`${file} is v${version}, and v${before} is published. No app goes back.`);
  if (version > before && version <= taken)
    throw new Refusal(
      `${file} is v${version}, and some apps have it as v${taken}. Raise it above.`,
    );
  return version !== before;
}

const isAnother = (entry, published) =>
  new Refusal(
    `${entry.file} is not the published one, though both are v${entry.of(published)[0]}, so no app would fetch it. Give it a version above v${takenVersion(entry, published)} in ${MANIFEST}, or take the published one.`,
  );

/** Those with a new version. Whatever has none must be what every app has already. */
async function filesToUpload(address, manifest, published, hashes) {
  const files = [];
  for (const entry of FILES) {
    const { file } = entry;
    if (!isNewer(entry, manifest, published)) {
      const wrong = await whatDiffers([`${address}/${file}`], hashes.get(file));
      if (wrong === ANOTHER) throw isAnother(entry, published);
      if (wrong && wrong !== NOT_THERE) throw new Refusal(`${address}/${file}: ${wrong}.`);
      if (!wrong) {
        console.log(`  = ${file}, v${entry.of(manifest)[0]} as before`);
        continue;
      }
    }
    files.push(file);
  }
  return files;
}

/** A run that broke off can have left the website ahead of GitHub. */
function requireNewForTheWebsite(manifest, onWebsite) {
  for (const entry of FILES)
    if (
      !isNewer(entry, manifest, onWebsite) &&
      addressIn(manifest, entry.file) !== addressIn(onWebsite, entry.file)
    )
      throw isAnother(entry, onWebsite);
}

/** With `isNewName` it can take long until the address is known, which is no failure. */
async function requirePublished(file, urls, expected, { isForPages, isNewName } = {}) {
  for (let attempt = 1, unknown = 0; ; ) {
    const wrong = await whatDiffers(urls, expected, isForPages);
    if (!wrong) return console.log(`  ✓ ${file}`);
    const isUnknown = !!isNewName && wrong.includes("ENOTFOUND");
    if (isUnknown ? ++unknown === NAME_ATTEMPTS : attempt === ATTEMPTS) {
      const where =
        urls.length > AT_ONCE ? `${urls[0]} and ${urls.length - 1} more` : urls.join(" + ");
      throw new Refusal(`${where} is not what was uploaded: ${wrong}.`);
    }
    if (!isUnknown) console.log(`  (${attempt++}/${ATTEMPTS}) ${file}: ${wrong}`);
    else if (unknown === 1)
      console.log("  The name is new and not known here yet. That can take half an hour...");
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }
}

function upload(files) {
  const args = ["release", "upload", TAG, ...files.map(at), "--repo", REPO, "--clobber"];
  const { status, error } = spawnSync("gh", args, { stdio: "inherit" });
  if (status !== 0)
    throw new Refusal(`The upload failed: ${error?.message ?? `gh ended with ${status}`}.`);
}

/** The manifest that the website's host has now, as text. Null before the first time. */
async function manifestOfTheWebsite() {
  const { hostname } = new URL(WEBSITE);
  const isThere = await lookup(hostname).catch(({ code }) => {
    if (code === "ENOTFOUND") return null;
    throw new Refusal(`${hostname} cannot be looked up (${code}).`);
  });
  return isThere && manifestAt(WEBSITE);
}

/** What the website's host is to give out, each with where it does and its content. */
async function websiteSet(manifest, hashes) {
  const files = [...FILES.map(({ file }) => file), AUDIO_PACKS].map((file) => {
    const size = file === AUDIO_PACKS ? 0 : fs.statSync(at(file)).size;
    return { file, urls: partAddresses(file, hashes.get(file), size), hash: hashes.get(file) };
  });
  const url = `${WEBSITE}/${MANIFEST}`;
  return [...files, { file: MANIFEST, urls: [url], hash: await hashOf([manifest]) }];
}

/** Says what it is that is not there, as everything is put there anew then. */
async function hasAll(set) {
  for (const { file, urls, hash } of set) {
    const wrong = await whatDiffers(urls, hash, true, answerAskedAgain);
    if (!wrong) continue;
    console.log(`  Not on the website as it is here: ${file} (${wrong})`);
    return false;
  }
  return true;
}

/** From the files whose hashes were compared with the published ones, and no others. */
async function deployForTheWebsite(contents, access) {
  const dir = path.join(ROOT, ".cache", "website-files");
  fs.rmSync(dir, { recursive: true, force: true });
  try {
    const [files, assets] = [path.join(dir, "files"), path.join(ROOT, "assets")];
    await layOut({ dir: files, assets, ...contents });
    deploy(dir, files, access);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

let consequence = "Nothing was uploaded.";
try {
  const manifest = requireWholeSet();
  const address = addressOfTheApp();
  const access = await cloudflareAccess();
  const hashes = await hashOwnFiles();
  console.log(`Comparing with what is published at ${address} and ${WEBSITE}...`);
  const published = await publishedManifest(address);
  const data = await filesToUpload(address, manifest, published, hashes);
  const forWebsite = websiteManifest(manifest, hashes);
  const onWebsite = await manifestOfTheWebsite();
  const before = onWebsite && JSON.parse(onWebsite);
  if (before) requireNewForTheWebsite(JSON.parse(forWebsite), before);
  const set = await websiteSet(forWebsite, hashes);
  const isOnWebsite = onWebsite === forWebsite && (await hasAll(set));
  if (data.length === 0 && isOnWebsite) throw new Refusal("Every file is published already.");
  if (data.length > 0) {
    console.log(`Uploading to ${REPO} release ${TAG}: ${data.join(", ")}`);
    consequence =
      "The manifest was not uploaded, so no app takes a new version yet. Put it right, and run this again.";
    upload(data);
    console.log("Comparing them there...");
    for (const file of data) await requirePublished(file, [`${address}/${file}`], hashes.get(file));
  }
  if (!isOnWebsite) {
    console.log(`Putting every file on ${WEBSITE}, in parts...`);
    const phones = data.length > 0 ? "Phones do not take the new one yet." : "Phones have theirs.";
    consequence = `The website has the version that ${WEBSITE}/${MANIFEST} names. ${phones} Put it right, and run this again.`;
    const isUnfinished = !!before && FILES.some(({ of }) => of(before)[0] !== of(published)[0]);
    await deployForTheWebsite({ manifest: forWebsite, hashes, before, isUnfinished }, access);
    console.log("Comparing them there...");
    for (const { file, urls, hash } of set)
      await requirePublished(file, urls, hash, { isForPages: true, isNewName: !before });
  }
  if (data.length > 0) {
    console.log("Uploading the manifest...");
    consequence = "Every other file is in its place. Run this again.";
    upload([MANIFEST]);
    await requirePublished(MANIFEST, [`${address}/${MANIFEST}`], hashes.get(MANIFEST));
  }
  console.log("✅ Published. Apps take the new versions from now on.");
} catch (err) {
  if (!(err instanceof Refusal)) throw err;
  console.log(`\n❌ ${err.message}\n${consequence}`);
  process.exitCode = 1;
}
