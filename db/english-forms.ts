/** What an English word is a form of: "ate" is eat, "women" woman, "cheaper" cheap. */

/** Each verb with its irregular forms. A form of two words is given for both, as "lay" is. */
const IRREGULAR_VERBS = `
be am is was were been|have has had|do does did done|go goes went gone|arise arose arisen
awake awoke awoken|bear bore borne|beat beaten|become became|begin began begun|bend bent|bind bound
bite bit bitten|bleed bled|blow blew blown|break broke broken|breed bred|bring brought|build built
burn burnt|buy bought|catch caught|choose chose chosen|cling clung|come came|creep crept|deal dealt
die dying|dig dug|draw drew drawn|dream dreamt|drink drank drunk|drive drove driven|eat ate eaten
fall fell fallen|feed fed|feel felt|fight fought|find found|flee fled|fly flew flown|free freed
forbid forbade forbidden|forget forgot forgotten|forgive forgave forgiven|freeze froze frozen
get got gotten|give gave given|grind ground|grow grew grown|hang hung|hear heard|hide hid hidden
hold held|keep kept|kneel knelt|know knew known|lay laid|lead led|lean leant|leap leapt|learn learnt
leave left|lend lent|lie lay lain lying|light lit|lose lost|make made|mean meant|meet met
mistake mistook mistaken|overcome overcame|overtake overtook overtaken|pay paid|prove proven
ride rode ridden|ring rang rung|rise rose risen|run ran|say said|see saw seen|seek sought|sell sold
send sent|sew sewn|shake shook shaken|shine shone|shoot shot|show shown|shrink shrank shrunk
sing sang sung|sink sank sunk|sit sat|sleep slept|slide slid|smell smelt|speak spoke spoken
spend spent|spill spilt|spin spun|spit spat|spoil spoilt|spring sprang sprung|stand stood|steal stole stolen|stick stuck
sting stung|stink stank stunk|strike struck stricken|swear swore sworn|sweep swept|swell swollen
swim swam swum|swing swung|take took taken|teach taught|tear tore torn|tell told|think thought
throw threw thrown|tie tying|understand understood|upset upsetting|wake woke woken|wear wore worn
weave wove woven|weep wept|win won|wind wound|withdraw withdrew withdrawn|write wrote written`;

/** And those that are plurals, or can be one. */
const IRREGULAR_PLURALS = `
child children|calf calves|foot feet|goose geese|half halves|knife knives|leaf leaves|leave leaves|life lives
loaf loaves|man men|mouse mice|ox oxen|person people|scarf scarves|shelf shelves|thief thieves
tooth teeth|wife wives|wolf wolves|live lives|woman women`;

const IRREGULAR_COMPARED = `good better best|bad worse worst|many more most
much more most|far farther further farthest furthest`;

function basesIn(table: string): Map<string, string[]> {
  const bases = new Map<string, string[]>();
  for (const word of table.trim().split(/[|\n]/)) {
    const [base, ...forms] = word.split(" ");
    for (const form of forms) bases.set(form, [...(bases.get(form) ?? []), base]);
  }
  return bases;
}

const irregularVerbs = basesIn(IRREGULAR_VERBS);
const irregularPlurals = basesIn(IRREGULAR_PLURALS);
const irregularCompared = basesIn(IRREGULAR_COMPARED);

/** Not "be", "ear" and "her" with an ending. */
const NO_FORMS = new Set(["being", "earring", "herring"]);

/** Of a verb with a word before it as well: "overslept" is oversleep. */
function verbsOf(word: string): string[] | undefined {
  const [, before = "", form = ""] =
    /^(fore|mis|out|over|re(?!lying|lay$|lent$)|under|un|up|with)(.{3,})$/.exec(word) ?? [];
  return irregularVerbs.get(word) ?? irregularVerbs.get(form)?.map((verb) => before + verb);
}

/** What -ing, -ed, -er and -est were added to: stopp(ed) is stop, hop(ed) hope, visit(ed) visit. */
function beforeEnding(stem: string): string[] {
  if (stem.length < 2 || !/[aeiouy]/.test(stem)) return [];
  if (/^[aeiou]([^aeiou])\1$/.test(stem)) return [stem]; // add, egg
  if (/([^aeiou])\1$/.test(stem)) {
    // "call" has both of its own, and "stop" has one.
    return /[lszfr]$/.test(stem) ? [stem, stem.slice(0, -1)] : [stem.slice(0, -1)];
  }
  // With one short vowel the last letter would be double, so this one has lost an e.
  if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(stem)) return [stem + "e"];
  return [stem, stem + "e"];
}

/** Not with a quote or a bracket, which a full-text query could not hold. */
const isWord = (text: string) => /^[\p{L}\p{M}'-]+$/u.test(text);

/** The words that `word` can be a plural, a past, an -ing form or a possessive of. */
export function baseForms(word: string): string[] {
  const irregular = verbsOf(word) ?? irregularPlurals.get(word);
  if (irregular) return irregular;
  if (NO_FORMS.has(word) || word.length < 3 || !isWord(word)) return [];
  if (/'s?$/.test(word)) {
    const owner = word.replace(/'s?$/, "");
    return [owner, ...baseForms(owner)];
  }
  if (word.length < 4) return [];
  if (word.endsWith("ing")) return beforeEnding(word.slice(0, -3));
  if (/^...+eed$/.test(word)) return [word.slice(0, -1)];
  if (/ie[sd]$/.test(word)) return [word.slice(0, -3) + "y", word.slice(0, -1)];
  if (/[^e]ed$/.test(word)) return beforeEnding(word.slice(0, -2));
  if (/^[^aeiou]+oes$/.test(word)) return [word.slice(0, -1)]; // shoes, toes
  if (/(s|x|z|ch|sh|o)es$/.test(word)) return [word.slice(0, -2), word.slice(0, -1)];
  if (/[^sui]s$/.test(word)) return [word.slice(0, -1)];
  return [];
}

/** Whether what `word` is a form of is a verb, as for "looked", "saw" and "looking". */
export const isFormOfVerb = (word: string) =>
  !word.includes(" ") && (verbsOf(word) !== undefined || /(ed|ing)$/.test(word));

/** The word that `word` compares: most in -er and -est are none, such as "letter" and "forest". */
export function comparedForms(word: string): string[] {
  if (irregularCompared.has(word)) return irregularCompared.get(word)!;
  const stem = isWord(word) ? /^(.{3,})(?:er|est)$/.exec(word)?.[1] : undefined;
  if (stem?.endsWith("i")) return [stem.slice(0, -1) + "y"];
  return stem ? beforeEnding(stem) : [];
}
