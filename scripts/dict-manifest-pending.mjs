/**
 * Says which tiers keep a dict manifest from being published, or from being live.
 *
 * Usage: node dict-manifest-pending.mjs --local <local-manifest>
 *        node dict-manifest-pending.mjs <local-manifest> < published-manifest
 *
 * With --local, exits 0 only when the manifest has a base, an extended and a strokes
 * version, and otherwise names the tiers without one. Against a published manifest,
 * exits 0 only when all three match. Anything else, a reply that is not a manifest
 * included, exits 1 and names what is awaited.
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

const localOnly = process.argv[2] === "--local";
const local = parse(readFileSync(process.argv[localOnly ? 3 : 2], "utf8"));

function missingTiers() {
  return Object.keys(TIERS).filter((tier) => !Number.isInteger(TIERS[tier](local)));
}

function pendingTiers() {
  const published = parse(readFileSync(0, "utf8"));
  return Object.entries(TIERS)
    .map(([tier, version]) => ({ tier, want: version(local), have: version(published) }))
    .filter(({ want, have }) => !Number.isInteger(want) || want !== have)
    .map(({ tier, want, have }) => `${tier} (CDN shows ${show(have)}, waiting for ${show(want)})`);
}

const problems = localOnly ? missingTiers() : pendingTiers();

if (problems.length > 0) {
  console.log(problems.join(", "));
  process.exitCode = 1;
}
