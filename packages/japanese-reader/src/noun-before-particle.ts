/**
 * A noun that everybody knows with a particle, where the dictionary has a verb that hardly anybody writes: 戦い|で is
 * read そよいで, 雪|がない すすがない, 愛|です めです, 侍|たち はべたち and 恋|って こって. See reader-lookup-decisions.md.
 */
/** But 草が戦いでいる is そよいで, as the wind does it. */
const DE_OR_DA = "(?:で(?!い[たてるまな])|だ(?!ち))";
/** 愛でる and 賞でる are written, of flowers. */
const NO_FORM_OF_MEDERU = "で(?![るたて]|ながら|よう|られ|させ|れば|つつ(?!ま)|ます|まし)";
const NOUN_AND_PARTICLE = new RegExp(
  `^(?:(?:戦い|扱い)(?=${DE_OR_DA})|[愛賞](?=${NO_FORM_OF_MEDERU})|[雪熱](?=がな[いかくけさ])|[侍将象](?=たち)|` +
    "[礼点](?=しか(?![けねるえ]))|(?:料理|恋|空|背|象|息|敵|熱|円|侍)(?=って))",
);
/** この曲って is the song, and 道が曲って the verb. */
const NOUN_BEHIND_THIS = /^(?:[曲点]|骨折)(?=って)/;
const THIS = /(?:[こそあど]の|[るいたな])$/;

/** Whether `span`, with `behind` behind it, goes on past a noun into the particle, 戦いで and 雪がない. */
export function goesPastNoun(span: string, behind: string, before: () => string): boolean {
  const text = span + behind.slice(0, 6);
  // 稲穂が風に戦いで and 枕もとに侍って are the verbs.
  if (/^(?:戦い|侍って)/.test(text) && /(?:に|風で)$/.test(before())) return false;
  const noun =
    NOUN_AND_PARTICLE.exec(text)?.[0] ??
    (NOUN_BEHIND_THIS.test(text) && THIS.test(before()) ? text.slice(0, text.indexOf("っ")) : "");
  return noun !== "" && span.length > noun.length;
}
