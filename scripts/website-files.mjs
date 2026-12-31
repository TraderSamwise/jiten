/**
 * The dictionary's files for the website: static assets at Cloudflare, which takes none over
 * 25 MiB. So each is cut there, and the app joins the parts (`partsOf()` in lib/file-parts.ts).
 * GitHub's own files cannot be read by a page, and it refuses many requests from one address.
 */
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as path from "path";

export const WEBSITE = "https://dict.jiten.tokyo";
const PART_BYTES = 25 * 1024 * 1024;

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
};

/** With the content in the name, no address ever has another file than it had. */
const nameOf = (file, hash) => file.replace(/\.db$/, `.${hash.slice(0, 16)}.db`);
const addressOf = (file, hash) => `${WEBSITE}/files/${nameOf(file, hash)}`;

/** The manifest with the website's address of each file. `hashes` has the content of each. */
export function websiteManifest(manifest, hashes) {
  const copy = structuredClone(manifest);
  for (const [file, placeIn] of Object.entries(ADDRESS_IN)) {
    const [place, key] = placeIn(copy);
    place[key] = `${addressOf(file, hashes.get(file))}#parts=${PART_BYTES}`;
  }
  return JSON.stringify(copy, null, 2);
}

export const partAddresses = (file, hash, sizeBytes) =>
  Array.from(
    { length: Math.ceil(sizeBytes / PART_BYTES) },
    (_, i) => `${addressOf(file, hash)}.${i}`,
  );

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

/** The parts that `before`, the manifest there now, names and the new one does not. */
async function keepFilesOf(before, manifest, dir) {
  const old = Object.values(ADDRESS_IN).flatMap((placeIn) => {
    const [place, key] = placeIn(before);
    const url = place?.[key]?.split("#")[0];
    return url?.startsWith(`${WEBSITE}/files/`) && !manifest.includes(url) ? [url] : [];
  });
  for (const url of old) {
    for (let i = 0; ; i++) {
      const answer = await fetch(`${url}.${i}`).catch((err) => {
        throw new Refusal(`${url}.${i} does not answer (${err.cause?.message ?? err.message}).`);
      });
      if (answer.status === 404) break;
      if (!answer.ok) throw new Refusal(`${url}.${i} answers with ${answer.status}.`);
      const target = path.join(dir, "files", path.basename(`${url}.${i}`));
      fs.writeFileSync(target, Buffer.from(await answer.arrayBuffer()));
    }
  }
}

/** Everything that the website's host is to have, in `dir`. */
export async function layOut({ dir, assets, manifest, hashes, before }) {
  fs.mkdirSync(path.join(dir, "files"), { recursive: true });
  for (const file of Object.keys(ADDRESS_IN))
    cut(path.join(assets, file), path.join(dir, "files", nameOf(file, hashes.get(file))));
  // For whoever has begun to download them.
  if (before) await keepFilesOf(before, manifest, dir);
  fs.writeFileSync(path.join(dir, "dict-manifest.json"), manifest);
  // No longer time in a browser's cache: the host would give it to a part that is missing, too.
  fs.writeFileSync(path.join(dir, "_headers"), "/*\n  Access-Control-Allow-Origin: *\n");
}

/** All of it at once: until it is done, and if it fails, the host has what it had. */
export function deploy(dir, { token, account }) {
  const config = `${dir}.json`;
  const settings = {
    name: "jiten-dict-files",
    account_id: account,
    compatibility_date: "2026-09-01",
    assets: { directory: dir },
    routes: [{ pattern: new URL(WEBSITE).host, custom_domain: true }],
    workers_dev: false,
    preview_urls: false,
    send_metrics: false,
  };
  fs.writeFileSync(config, JSON.stringify(settings));
  const env = { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account };
  const args = ["deploy", "--config", config];
  const { status, error } = spawnSync("wrangler", args, { stdio: "inherit", env });
  fs.rmSync(config);
  if (status !== 0)
    throw new Refusal(`The website's host: ${error?.message ?? `wrangler ended with ${status}`}.`);
}
