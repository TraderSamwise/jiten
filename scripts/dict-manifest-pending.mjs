/**
 * Says which tiers of a published dict manifest are not at the local version.
 *
 * Usage: node dict-manifest-pending.mjs <local-manifest> < published-manifest
 *
 * Exits 0 only when the base, extended and strokes versions all match. Anything
 * else, a reply that is not a manifest included, exits 1 and names what is awaited.
 */
import { readFileSync } from "fs";

const TIERS = {
  base: (manifest) => manifest?.version,
  extended: (manifest) => manifest?.extended?.version,
  strokes: (manifest) => manifest?.strokes?.version,
};

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const show = (version) => (Number.isInteger(version) ? `v${version}` : "no version");

const local = parse(readFileSync(process.argv[2], "utf8"));
const published = parse(readFileSync(0, "utf8"));

const pending = Object.entries(TIERS)
  .map(([tier, version]) => ({ tier, want: version(local), have: version(published) }))
  .filter(({ want, have }) => !Number.isInteger(want) || want !== have)
  .map(({ tier, want, have }) => `${tier} (CDN shows ${show(have)}, waiting for ${show(want)})`);

if (pending.length > 0) {
  console.log(pending.join(", "));
  process.exitCode = 1;
}
