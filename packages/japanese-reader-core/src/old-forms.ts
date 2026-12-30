import { isKanji } from "./japanese-text";

/** An old form or another way to write a kanji, then the one form that stands for both here, and so on. */
const FORMS =
  "亞亜惡悪壓圧圍囲醫医爲為壹壱隱隠榮栄營営衞衛驛駅圓円鹽塩緣縁艷艶應応歐欧毆殴櫻桜奧奥橫横溫温穩穏假仮價価畫画會会壞壊懷懐繪絵擴拡殼殻覺覚學学嶽岳樂楽勸勧卷巻歡歓罐缶觀観閒間關関" +
  "陷陥巖巌顏顔歸帰氣気龜亀僞偽戲戯犧犠舊旧據拠擧挙虛虚峽峡挾挟狹狭鄕郷曉暁區区驅駆勳勲薰薫羣群徑径惠恵溪渓經経繼継莖茎螢蛍輕軽鷄鶏雞鶏藝芸擊撃缺欠儉倹劍剣劒剣圈圏檢検權権獻献縣県" +
  "險険顯顕驗験嚴厳效効恆恒廣広鑛鉱礦鉱號号國国圀国濟済碎砕齋斎劑剤雜雑參参慘惨棧桟蠶蚕贊賛殘残絲糸齒歯兒児辭辞濕湿實実舍舎寫写釋釈壽寿收収從従澁渋獸獣縱縦肅粛處処敍叙奬奨將将燒焼" +
  "稱称證証乘乗剩剰壤壌孃嬢條条淨浄狀状疊畳讓譲釀醸囑嘱觸触寢寝愼慎晉晋眞真盡尽圖図粹粋醉酔隨随髓髄數数樞枢聲声靜静齊斉攝摂竊窃專専戰戦淺浅潛潜纖繊踐践錢銭禪禅雙双壯壮搜捜插挿爭争" +
  "總総聰聡莊荘裝装騷騒臟臓藏蔵屬属續続墮堕體体對対帶帯滯滞臺台瀧滝擇択澤沢單単擔担膽胆團団彈弾斷断癡痴遲遅晝昼蟲虫鑄鋳廳庁聽聴鎭鎮遞逓鐵鉄轉転點点傳伝黨党盜盗燈灯當当鬪闘德徳獨独" +
  "讀読屆届貳弐腦脳霸覇廢廃拜拝賣売麥麦發発髮髪拔抜蠻蛮祕秘濱浜甁瓶拂払佛仏倂併竝並變変邊辺邉辺辨弁瓣弁辯弁舖舗寶宝豐豊沒没飜翻槇槙萬万滿満默黙彌弥藥薬譯訳豫予餘余與与譽誉搖揺樣様" +
  "謠謡來来賴頼亂乱覽覧龍竜兩両獵猟綠緑壘塁勵励禮礼隸隷靈霊齡齢戀恋爐炉勞労樓楼郞郎祿禄錄録灣湾鍊錬涉渉歷歴曆暦淚涙每毎步歩黃黄黑黒歲歳產産說説銳鋭稅税脫脱悅悦閱閲戶戸敎教靑青淸清" +
  "卽即旣既緖緒晚晩册冊內内姬姫巢巣增増寬寛冰氷污汚亙亘彥彦顚顛塡填頰頬剝剥强強吳呉娛娯遙遥堯尭曾曽萠萌檜桧埜野嶋島嶌島冨富峯峰鷗鴎啞唖﨑崎髙高濤涛嚙噛壺壷瘦痩麴麹蠟蝋摑掴蟬蝉蔣蒋" +
  "醬醤鹼鹸禱祷屛屏幷并萊莱藪薮籠篭蘆芦淵渕竈竃龝秋穐秋舘館昻昂冐冒凾函凉涼凜凛兔兎檮梼卻却絕絶尙尚煕熙駈駆盃杯揷挿徵徴揭掲渴渇瀨瀬祢禰稻稲穗穂穰穣薗園晄晃嵜崎塲場糓穀窗窓牀床寳宝𢌞廻";

const newForm = new Map<string, string>();
const forms = [...FORMS];
for (let i = 0; i < forms.length; i += 2) newForm.set(forms[i], forms[i + 1]);

const HAS_OLD_FORM = new RegExp(`[${[...newForm.keys()].join("")}]`, "u");

/** A text with each kanji in the form of today: 讀者 is 読者. Each stays one character. */
export function inNewForms(text: string): string {
  if (!HAS_OLD_FORM.test(text)) return text;
  return Array.from(text, (character) => newForm.get(character) ?? character).join("");
}

/**
 * A word in the forms of today, or null where it has none but those. A lone kanji is left as it
 * is: a dictionary reads 眞 as まこと and 真 as しん, and an old book mostly means the first.
 */
export function wordInNewForms(word: string): string | null {
  const inUse = inNewForms(word);
  if (inUse === word) return null;
  return [...word].filter((ch) => ch === "々" || isKanji(ch)).length > 1 ? inUse : null;
}
