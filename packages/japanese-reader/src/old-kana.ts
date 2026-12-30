import { toHiragana } from "wanakana";

/** "あお かこ" as { あ: "お", か: "こ" }. */
const pairs = (text: string): Record<string, string> =>
  Object.fromEntries(text.split(" ").map(([from, to]) => [from, to]));

const O_OF_A = pairs("あお かこ がご さそ ざぞ たと だど なの はほ ばぼ ぱぽ まも やよ らろ わお");
const I_OF_E = pairs("えい けき げぎ せし ぜじ てち でじ ねに へひ べび ぺぴ めみ れり");
const H_ROW = pairs("はわ ひい ふう へえ ほお");
const NEW_FORMS = pairs(
  "ぢじ づず ゐい ゑえ をお ゖか っつ ゃや ゅゆ ょよ ぁあ ぃい ぅう ぇえ ぉお",
);

/**
 * A reading in a form that is the same in the kana of old books and in today's: いつしやう and いっしょう,
 * いんだう and いんどう, をかし and おかし. Only to compare two readings, never to show one.
 */
export function comparableReading(reading: string): string {
  return toHiragana(reading)
    .replace(/[ぢづゐゑをゖっゃゅょぁぃぅぇぉ]/g, (kana) => NEW_FORMS[kana])
    .replace(/くわ/g, "か")
    .replace(/ぐわ/g, "が")
    .replace(/(?<=.)[はひふへほ]/g, (kana) => H_ROW[kana])
    .replace(/[あかがさざただなはばぱまやらわ](?=う)/g, (kana) => O_OF_A[kana])
    .replace(/[えけげせぜてでねへべぺめれ](?=う)/g, (kana) => `${I_OF_E[kana]}よ`)
    .replace(/[きぎしじちにひびぴみり](?=う)/g, (kana) => `${kana}ゆ`);
}
