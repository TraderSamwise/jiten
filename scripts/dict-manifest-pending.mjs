// Exits 1 and names the tiers at fault, or 0 when every tier passes:
//   dict-manifest-pending.mjs --local <local-manifest>              has a version
//   dict-manifest-pending.mjs <local-manifest> < published-manifest  is at the local version
import { readFileSync } from "fs";

const TIERS = {
  base: (manifest) => manifest?.version,
  extended: (manifest) => manifest?.extended?.version,
  strokes: (manifest) => manifest?.strokes?.version,
  course: (manifest) => manifest?.course?.version,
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
