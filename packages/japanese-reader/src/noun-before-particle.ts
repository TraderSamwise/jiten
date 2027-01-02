/**
 * A noun that everybody knows with a particle, where the dictionary has a verb that hardly anybody writes: 戦い|で is
 * read そよいで, 雪|がない すすがない, 愛|です めです, 侍|たち はべたち and 恋|って こって. See reader-lookup-decisions.md.
 */
/** But 草が戦いでいる is そよいで, as the wind does it. */
const DE_OR_DA = "(?:で(?!い[たてるまな]|ゐ|お[りる])|だ(?!ち))";
/** 愛でる and 賞でる are written, of flowers. */
const NO_FORM_OF_MEDERU =
  "で(?![るたてずぬよ給]|ながら|なさ|そう|に(?!は)|たま|られ|させ|れば|つつ(?!ま)|ます|まし)";
/** 恋って何, and not 道が曲っている, 顔が熱って来た and 侍っております. */
const TTE = "って(?!い[たてるま]|[ゐ居]|き[たてま]|来[たてる]|く[るれ]|行[くっ]|お[りる]|しま)";
const NOUN_AND_PARTICLE = new RegExp(
  `^(?:(?:戦い|扱い)(?=${DE_OR_DA})|[愛賞](?=${NO_FORM_OF_MEDERU})|[雪熱](?=がな[いかくけさ])|[侍将象](?=たち)|` +
    `[礼点](?=しか(?![けねるえ]))|(?:料理|恋|空|背|象|息|敵|熱|円|侍)(?=${TTE}))`,
);
/** この曲って is the song, and 道が曲って the verb. */
const NOUN_BEHIND_THIS = new RegExp(`^(?:[曲点]|骨折)(?=${TTE})`);
const THIS =
  /(?:[こそあど](?:の|んな)|\p{Script=Han}[ぁ-ゖ]{0,2}[るいなた]|いい|みんなの|[\p{Script=Han}ァ-ヶー]の)$/u;

/** Whether `span`, with `behind` behind it, goes on past a noun into the particle, 戦いで and 雪がない. */
export function goesPastNoun(span: string, behind: string, before: () => string): boolean {
  const text = span + behind.slice(0, 6);
  const always = NOUN_AND_PARTICLE.exec(text)?.[0];
  const noun = always ?? NOUN_BEHIND_THIS.exec(text)?.[0];
  if (!noun || span.length <= noun.length) return false;
  const inFront = before();
  // 花を愛で、 and 龍を象って, 稲穂が風に戦いで and 枕もとに侍って are the verbs. But not 城を侍たちが囲む.
  const isOfPeople = text.startsWith("たち", noun.length);
  if (inFront.endsWith("を") && noun !== "戦い" && !isOfPeople) return false;
  if (/^(?:戦い|侍)$/.test(noun) && !isOfPeople && /(?:に|風で)$/.test(inFront)) return false;
  return !!always || THIS.test(inFront);
}
