/**
 * The dictionary's files for the website: static assets at Cloudflare, which takes none over
 * 25 MiB. So each is cut there, and the app joins the parts (`partsOf()` in lib/file-parts.ts).
 * GitHub's own files cannot be read by a page, and it refuses many requests from one address.
 */
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { audioPacks, PACKS } from "./audio-packs.mjs";

export const WEBSITE = "https://dict.jiten.tokyo";
const PART_BYTES = 25 * 1024 * 1024;
const CLOUDFLARE = "https://api.cloudflare.com/client/v4";
/** The addresses of the version before whose files are still there. */
const KEPT = "kept.json";

/** The recordings of the audio file in small packs, which only the website has. */
export const AUDIO_PACKS = `audio-packs-${PACKS}`;
/** How many there are at an address, or none if it is that of a file in parts. */
const packsAt = (url) => Number(/\/audio-packs-(\d+)\./.exec(url)?.[1] ?? 0);
/** So many packs are asked for at once: one after the other they would take minutes. */
export const AT_ONCE = 16;
/** One request of many can fail by chance. */
export const TRIES = 3;

/** Of what the person who publishes can put right. */
export class Refusal extends Error {}

/** Where the manifest has the address of each file. */
const ADDRESS_IN = {
  "dictionary.db": (m) => [m, "url"],
  "dictionary-mini.db": (m) => [m, "miniUrl"],
  "dictionary-audio.db": (m) => [m, "audioUrl"],
  "dictionary-strokes.db": (m) => [m.strokes, "url"],
  "dictionary-extended.db": (m) => [m.extended, "url"],
  "dictionary-course.db": (m) => [m.course, "url"],
  [AUDIO_PACKS]: (m) => [m.audioPacks, "url"],
};

/** With the content in the name, no address ever has another file than it had. */
const nameOf = (file, hash) => file.replace(/(\.db)?$/, `.${hash.slice(0, 16)}$1`);
const addressOf = (file, hash) => `${WEBSITE}/files/${nameOf(file, hash)}`;

/** The manifest with the website's address of each file. `hashes` has the content of each. */
export function websiteManifest(manifest, hashes) {
  const copy = { ...structuredClone(manifest), audioPacks: { count: PACKS } };
  for (const [file, placeIn] of Object.entries(ADDRESS_IN)) {
    const [place, key] = placeIn(copy);
    const address = addressOf(file, hashes.get(file));
    place[key] = file === AUDIO_PACKS ? address : `${address}#parts=${PART_BYTES}`;
  }
  return JSON.stringify(copy, null, 2);
}

export const partAddresses = (file, hash, sizeBytes) =>
  Array.from(
    { length: file === AUDIO_PACKS ? PACKS : Math.ceil(sizeBytes / PART_BYTES) },
    (_, i) => `${addressOf(file, hash)}.${i}`,
  );

/** What the packs are made of, wherever the other files are. */
export const packsIn = (assets) => audioPacks(path.join(assets, "dictionary-audio.db"));

function cut(source, target) {
  const from = fs.openSync(source, "r");
  try {
    const buffer = Buffer.alloc(PART_BYTES);
    for (let i = 0; ; i++) {
      const length = fs.readSync(from, buffer, 0, PART_BYTES, i * PART_BYTES);
      if (length === 0) return;
      fs.writeFileSync(`${target}.${i}`, buffer.subarray(0, length));
    }
  } finally {
    fs.closeSync(from);
  }
}

/** What an address answers, or null for 404. */
export async function ask(url, options) {
  const answer = await fetch(url, options).catch((err) => {
    throw new Refusal(`${url} does not answer (${err.cause?.message ?? err.message}).`);
  });
  if (answer.status === 404) return null;
  if (!answer.ok) throw new Refusal(`${url} answers with ${answer.status}.`);
  return answer.arrayBuffer().catch((err) => {
    throw new Refusal(`${url} broke off (${err.cause?.message ?? err.message}).`);
  });
}

const textOf = (bytes) => new TextDecoder().decode(bytes);

export function addressIn(manifest, file) {
  const [place, key] = ADDRESS_IN[file](manifest);
  return place?.[key]?.split("#")[0];
}

/**
 * The files of the version before. If the same files are put there again, or the last run did not
 * get to its end, those that it kept can still be in use as well.
 */
async function addressesToKeep(before, manifest, isUnfinished) {
  const old = Object.keys(ADDRESS_IN)
    .map((file) => addressIn(before, file))
    .filter((url) => url && !manifest.includes(url));
  if (old.length > 0 && !isUnfinished) return old;
  const kept = await askAgain(`${WEBSITE}/${KEPT}`, { cache: "no-store" });
  const all = new Set([...old, ...(kept ? JSON.parse(textOf(kept)) : [])]);
  return [...all].filter((url) => !manifest.includes(url));
}

/**
 * One request can fail by chance, or say that there is none, which must not end a run that has
 * uploaded already. Each of the two counts only when it has come three times.
 */
async function askAgain(url, options) {
  for (let failed = 0, missing = 0; ; ) {
    try {
      const answer = await ask(url, options);
      if (answer || ++missing === TRIES) return answer;
    } catch (err) {
      if (++failed === TRIES) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function keep(urls, dir) {
  const write = (url, part) =>
    fs.writeFileSync(path.join(dir, "files", path.basename(url)), Buffer.from(part));
  for (const url of urls) {
    const packs = packsAt(url);
    for (let i = 0; i < packs; i += AT_ONCE) {
      const some = Array.from(
        { length: Math.min(AT_ONCE, packs - i) },
        (_, n) => `${url}.${i + n}`,
      );
      const found = await Promise.all(some.map((url) => askAgain(url)));
      found.forEach((pack, n) => {
        if (pack) write(some[n], pack);
        else console.log(`  ${some[n]} is not there, so it cannot be kept.`);
      });
    }
    for (let i = 0; packs === 0; i++) {
      const part = await askAgain(`${url}.${i}`);
      if (!part) break;
      write(`${url}.${i}`, part);
    }
  }
  fs.writeFileSync(path.join(dir, KEPT), JSON.stringify(urls));
}

/** Everything that the website's host is to have, in `dir`. */
export async function layOut({ dir, assets, manifest, hashes, before, isUnfinished }) {
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  for (const file of Object.keys(ADDRESS_IN)) {
    const target = path.join(dir, "files", nameOf(file, hashes.get(file)));
    if (file !== AUDIO_PACKS) cut(path.join(assets, file), target);
    else {
      let i = 0;
      for (const pack of packsIn(assets)) fs.writeFileSync(`${target}.${i++}`, pack);
    }
  }
  // For whoever has begun to download them.
  await keep(before ? await addressesToKeep(before, manifest, isUnfinished) : [], dir);
  fs.writeFileSync(path.join(dir, "dict-manifest.json"), manifest);
  // No longer time in a browser's cache: the host would give it to a part that is missing, too.
  fs.writeFileSync(path.join(dir, "_headers"), "/*\n  Access-Control-Allow-Origin: *\n");
}

/** Throws unless the token can list the Workers of the account, which says nothing of its other rights. */
export async function requireAccess({ token, account }) {
  const url = `${CLOUDFLARE}/accounts/${account}/workers/scripts`;
  if (!(await ask(url, { headers: { Authorization: `Bearer ${token}` } })))
    throw new Refusal(`Cloudflare knows no account ${account}.`);
}

/**
 * Files and manifest change at once. The domain is set up after that, so this can also fail when
 * the host has them already. `dir` is new, and holds no `.env`, which wrangler would read.
 */
export function deploy(dir, files, { token, account }) {
  const config = path.join(dir, "wrangler.json");
  const settings = {
    name: "jiten-dict-files",
    account_id: account,
    compatibility_date: "2026-09-01",
    assets: { directory: files },
    routes: [{ pattern: new URL(WEBSITE).host, custom_domain: true }],
    workers_dev: false,
    preview_urls: false,
    send_metrics: false,
  };
  fs.writeFileSync(config, JSON.stringify(settings));
  // Another account's key would go before the token.
  const others = Object.entries(process.env).filter(([name]) => !/^(CLOUDFLARE|CF)_/.test(name));
  const env = {
    ...Object.fromEntries(others),
    CLOUDFLARE_API_TOKEN: token,
    CLOUDFLARE_ACCOUNT_ID: account,
  };
  const args = ["deploy", "--config", config];
  const { status, error } = spawnSync("wrangler", args, { stdio: "inherit", env, cwd: dir });
  if (status !== 0)
    throw new Refusal(`The website's host: ${error?.message ?? `wrangler ended with ${status}`}.`);
}
