/**
 * JMdict `misc` codes, spelled out. The dictionary stores them as a
 * comma-separated string on each sense ("abbr", "uk, col"), which is how it
 * records that 各停 is short for 各駅停車 — information the app kept but never
 * showed. Anything not in the table is passed through as written rather than
 * dropped, so a new JMdict code degrades to its raw form instead of vanishing.
 */
const MISC_LABELS: Record<string, string> = {
  abbr: "abbreviation",
  arch: "archaic",
  char: "character",
  chn: "children's language",
  col: "colloquial",
  company: "company name",
  creat: "creature",
  dated: "dated",
  dei: "deity",
  derog: "derogatory",
  doc: "document",
  euph: "euphemistic",
  ev: "event",
  fam: "familiar language",
  fem: "female term or language",
  fict: "fiction",
  form: "formal",
  given: "given name",
  group: "group",
  hist: "historical",
  hon: "honorific",
  hum: "humble",
  id: "idiomatic expression",
  joc: "jocular",
  leg: "legend",
  "m-sl": "manga slang",
  male: "male term or language",
  myth: "mythology",
  "net-sl": "internet slang",
  obj: "object",
  obs: "obsolete",
  "on-mim": "onomatopoeic or mimetic",
  organization: "organization name",
  person: "person",
  place: "place name",
  poet: "poetical",
  pol: "polite",
  product: "product name",
  proverb: "proverb",
  quote: "quotation",
  rare: "rare",
  sens: "sensitive",
  serv: "service",
  ship: "ship name",
  sl: "slang",
  surname: "surname",
  uk: "usually written in kana",
  unclass: "unclassified name",
  vulg: "vulgar",
  work: "work of art or literature",
  yoji: "four-character idiom",
};

/** JMnedict types of names, where they are called something else than as a remark on a word. */
const NAME_LABELS: Record<string, string> = {
  ...MISC_LABELS,
  company: "company",
  fem: "female name",
  masc: "male name",
  organization: "organization",
  place: "place",
  product: "product",
  ship: "ship",
  station: "station",
  unclass: "name",
};

/** One label for several codes, whose difference the word itself shows (書く is `v5k`). */
const all = (label: string, codes: string) =>
  Object.fromEntries(codes.split(" ").map((code) => [code, label]));

/** JMdict part-of-speech codes, after its own descriptions. */
const POS_LABELS: Record<string, string> = {
  "adj-f": "prenominal",
  "adj-i": "i-adjective",
  "adj-ix": "i-adjective (yoi/ii)",
  "adj-kari": "kari-adjective (archaic)",
  "adj-ku": "ku-adjective (archaic)",
  "adj-na": "na-adjective",
  "adj-nari": "nari-adjective (archaic)",
  "adj-no": "no-adjective",
  "adj-pn": "pre-noun adjectival",
  "adj-shiku": "shiku-adjective (archaic)",
  "adj-t": "taru-adjective",
  adv: "adverb",
  "adv-to": "adverb with to",
  aux: "auxiliary",
  "aux-adj": "auxiliary adjective",
  "aux-v": "auxiliary verb",
  conj: "conjunction",
  cop: "copula",
  ctr: "counter",
  exp: "expression",
  int: "interjection",
  n: "noun",
  "n-adv": "adverbial noun",
  "n-pr": "proper noun",
  "n-pref": "noun used as a prefix",
  "n-suf": "noun used as a suffix",
  "n-t": "temporal noun",
  num: "numeric",
  pn: "pronoun",
  pref: "prefix",
  prt: "particle",
  suf: "suffix",
  unc: "unclassified",
  "v-unspec": "verb",
  ...all("ichidan verb", "v1 v1-s"),
  ...all("upper nidan verb (archaic)", "v2b-k v2d-k v2g-k v2h-k v2k-k v2m-k v2r-k v2t-k v2y-k"),
  ...all(
    "lower nidan verb (archaic)",
    "v2a-s v2b-s v2d-s v2g-s v2h-s v2k-s v2m-s v2n-s v2r-s v2s-s v2t-s v2w-s v2y-s v2z-s",
  ),
  ...all("yodan verb (archaic)", "v4b v4g v4h v4k v4m v4n v4r v4s v4t"),
  ...all("godan verb", "v5b v5g v5k v5m v5n v5r v5s v5t v5u"),
  ...all("godan verb (irregular)", "v5aru v5k-s v5r-i v5u-s v5uru"),
  vi: "intransitive verb",
  vk: "kuru verb",
  vn: "irregular nu verb",
  vr: "irregular ru verb",
  vs: "suru verb",
  "vs-c": "su verb",
  "vs-i": "suru verb (irregular)",
  "vs-s": "suru verb (special class)",
  vt: "transitive verb",
  vz: "zuru verb",
};

/** JMdict field-of-use codes, after its own descriptions. */
const FIELD_LABELS: Record<string, string> = {
  agric: "agriculture",
  anat: "anatomy",
  archeol: "archeology",
  archit: "architecture",
  art: "art and aesthetics",
  astron: "astronomy",
  audvid: "audiovisual",
  aviat: "aviation",
  baseb: "baseball",
  biochem: "biochemistry",
  biol: "biology",
  bot: "botany",
  boxing: "boxing",
  Buddh: "Buddhism",
  bus: "business",
  cards: "card games",
  chem: "chemistry",
  chmyth: "Chinese mythology",
  Christn: "Christianity",
  civeng: "civil engineering",
  cloth: "clothing",
  comp: "computing",
  cryst: "crystallography",
  dent: "dentistry",
  ecol: "ecology",
  econ: "economics",
  elec: "electricity",
  electr: "electronics",
  embryo: "embryology",
  engr: "engineering",
  ent: "entomology",
  figskt: "figure skating",
  film: "film",
  finc: "finance",
  fish: "fishing",
  food: "food and cooking",
  gardn: "gardening",
  genet: "genetics",
  geogr: "geography",
  geol: "geology",
  geom: "geometry",
  go: "go",
  golf: "golf",
  gramm: "grammar",
  grmyth: "Greek mythology",
  hanaf: "hanafuda",
  horse: "horse racing",
  internet: "Internet",
  jpmyth: "Japanese mythology",
  kabuki: "kabuki",
  law: "law",
  ling: "linguistics",
  logic: "logic",
  MA: "martial arts",
  mahj: "mahjong",
  manga: "manga",
  math: "mathematics",
  mech: "mechanical engineering",
  med: "medicine",
  met: "meteorology",
  mil: "military",
  min: "mineralogy",
  mining: "mining",
  motor: "motorsport",
  music: "music",
  noh: "noh",
  ornith: "ornithology",
  paleo: "paleontology",
  pathol: "pathology",
  pharm: "pharmacology",
  phil: "philosophy",
  photo: "photography",
  physics: "physics",
  physiol: "physiology",
  politics: "politics",
  print: "printing",
  prowres: "professional wrestling",
  psy: "psychiatry",
  psyanal: "psychoanalysis",
  psych: "psychology",
  rail: "railway",
  rommyth: "Roman mythology",
  Shinto: "Shinto",
  shogi: "shogi",
  ski: "skiing",
  sports: "sports",
  stat: "statistics",
  stockm: "stock market",
  sumo: "sumo",
  surg: "surgery",
  telec: "telecommunications",
  tradem: "trademark",
  tv: "television",
  vet: "veterinary medicine",
  vidg: "video games",
  zool: "zoology",
};

/** Every JMdict code that the tables spell out. */
export const KNOWN_MISC_CODES: ReadonlySet<string> = new Set(Object.keys(MISC_LABELS));
export const KNOWN_POS_CODES: ReadonlySet<string> = new Set(Object.keys(POS_LABELS));
export const KNOWN_FIELD_CODES: ReadonlySet<string> = new Set(Object.keys(FIELD_LABELS));

function labelsOf(codes: string | null | undefined, labels: Record<string, string>): string[] {
  if (!codes) return [];
  return codes
    .split(",")
    .map((code) => code.trim())
    .filter(Boolean)
    .map((code) => labels[code] ?? code);
}

/** Readable labels for a sense's `misc` string, in the order the dictionary lists them. */
export function formatSenseMisc(misc: string | null | undefined): string[] {
  return labelsOf(misc, MISC_LABELS);
}

const CRUDE_CODES = ["derog", "vulg"];
const SLANG_CODES = ["sl", "net-sl", "m-sl"];

const codesAmong = (misc: string | null | undefined, wanted: string[]) =>
  (misc ?? "")
    .split(",")
    .map((code) => code.trim())
    .filter((code) => wanted.includes(code));

/** What has to be said of a sense wherever its meaning stands alone: " (derogatory, slang)", or nothing. */
export function markOfSense(misc: string | null | undefined): string {
  const codes = codesAmong(misc, [...CRUDE_CODES, ...SLANG_CODES]);
  return codes.length > 0 ? ` (${formatSenseMisc(codes.join(", ")).join(", ")})` : "";
}

export const isCrudeSense = (misc: string | null | undefined) =>
  codesAmong(misc, CRUDE_CODES).length > 0;

/** What a name is, such as "Place, surname", or null if that is not known. */
export function formatNameTypes(types: string | null | undefined): string | null {
  const label = labelsOf(types, NAME_LABELS).join(", ");
  return label ? label[0].toUpperCase() + label.slice(1) : null;
}

/** Readable labels for a sense's `field` string. */
export function formatSenseField(field: string | null | undefined): string[] {
  return labelsOf(field, FIELD_LABELS);
}

/** Readable labels for a sense's parts of speech, each of them once. */
export function formatPartsOfSpeech(codes: string[]): string[] {
  return [...new Set(codes.map((code) => POS_LABELS[code] ?? code))];
}

/** True when the sense is marked as an abbreviation of a longer form. */
export function isAbbreviationSense(misc: string | null | undefined): boolean {
  if (!misc) return false;
  return misc.split(",").some((code) => code.trim() === "abbr");
}
