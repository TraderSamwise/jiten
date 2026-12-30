import { toHiragana } from "wanakana";

/** "あお かこ" as { あ: "お", か: "こ" }. */
const pairs = (text: string): Record<string, string> =>
  Object.fromEntries(text.split(" ").map(([from, to]) => [from, to]));

const O_OF_A = pairs("あお かこ がご さそ ざぞ たと だど なの はほ ばぼ ぱぽ まも やよ らろ わお");
const I_OF_E = pairs("けき げぎ せし ぜじ てち でじ ねに へひ べび ぺぴ めみ れり");
const H_ROW = pairs("はわ ひい ふう へえ ほお");
const NEW_FORMS = pairs(
  "ぢじ づず ゐい ゑえ をお ゖか っつ ゃや ゅゆ ょよ ぁあ ぃい ぅう ぇえ ぉお",
);
const VOICED_MARK = "\u3099";

/** こゝろ and かゞみ written out. */
function withoutIterationMarks(reading: string): string {
  return reading.replace(/([ぁ-ゖ])([ゝゞヽヾ])/g, (_, kana: string, mark: string) => {
    if (/[ゝヽ]/.test(mark)) return kana + kana;
    return kana + (kana.normalize("NFD")[0] + VOICED_MARK).normalize("NFC");
  });
}

/**
 * A reading in a form that most words have alike in the kana of old books and in today's: いつしやう and
 * いっしょう, いんだう and いんどう, こゝろ and こころ. Other words can share it too, むかう and むこう, so it is
 * only for a reading that is none of today's.
 */
export function comparableReading(reading: string): string {
  return withoutIterationMarks(toHiragana(reading))
    .replace(/[ぢづゐゑをゖっゃゅょぁぃぅぇぉ]/g, (kana) => NEW_FORMS[kana])
    .replace(/くわ/g, "か")
    .replace(/ぐわ/g, "が")
    .replace(/(?<=.)[はひふへほ]/g, (kana) => H_ROW[kana])
    .replace(/(?<=[あかがさざただなはばぱまやらわ])お/g, "う") // たふれる is たおれる
    .replace(/[あかがさざただなはばぱまやらわ](?=う)/g, (kana) => O_OF_A[kana])
    .replace(/え(?=う)/g, "よ")
    .replace(/い(?=う)/g, "ゆ")
    .replace(/[けげせぜてでねへべぺめれ](?=う)/g, (kana) => `${I_OF_E[kana]}よ`)
    .replace(/[きぎしじちにひびぴみり](?=う)/g, (kana) => `${kana}ゆ`);
}
