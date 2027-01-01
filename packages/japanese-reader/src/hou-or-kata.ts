/**
 * Whether 方 alone is ほう, a side or the one of two, or かた, a person or a way. Both are N5 and own the kanji, so only
 * what stands around it tells. Counted on 778 places of Tatoeba and read in the books, see reader-lookup-decisions.md.
 */

/** 弾き方 is かた behind any stem, and in い the verbs have to be named: 笑い方, but 高い方. */
const STEM_IN_I =
  /[歌唄笑飼扱使買習洗言云思違戦闘払食吸縫問装舞向狙酔誘争競拾会逢合結]い$|(?:しま|あつか|つか|あしら|ふるま)い$/;
/** Who can only be a person there: 男性の方, 近眼の方, and the lady お市の方. */
const PERSON =
  /(?:男性|女性|外国人?|日本人|[社会店議役]員|患者|記者|読者|学者|担当者?|係|教師|先生|客様?|婦人|生徒|学生|新入生|警察官|秘書|教徒|信者|高齢者?|年寄り|年配|家族|身内|在住|初診|近眼|[初は]じめて|応募|賛成|反対|希望|未満|以上|以下|妊娠中|次|皆さん|みなさん|相手|貴社|ご存じ|お市|(?<!彼)[女男])の$/;
/** What is said of a person, 方がお見えになる, and not 方がおもしろい. */
const GUEST =
  /^[がはもでに]?、?(?:お(?!かし|もしろ|そ|も|と)|ご(?!ざ)|いらっしゃ|いらし|来(?:られ|まし|た)|出て来|見え|どなた|誰|いませ|いれば|いるなら|立ち寄|会[いっ]|よろしく)/;
/** 方が早い, also behind という. */
const IS_BETTER =
  /^が(?:い[いか]|良|よ[いかさ]|よろし|まし|マシ|早|速|多|ずっと|もっと|はるか|おかし|無理)/;
const NAMED = /(?:さん|様|さま|氏|くん|君)(?:と(?:か)?(?:いう|言う|云う))$/;
/** Of a person, いい方です. */
const KIND =
  /(?:いい|よい|良い|美し|可愛|かわい|優し|やさし|柔らか|素晴らし|珍し|偉|えら|怖|こわ|ひど)い?$|お\p{Script=Han}+い$/u;
/** 音の来る方を見る and その方に向かう. */
const TOWARDS = /^(?:を(?:見|向|振|指|眺|睨|覗)|に(?:向|近|走|進|目|顔|歩))/;
/** その方が長良川博士です. */
const IS_SOMEBODY = /^が[^、。]{0,10}(?:博士|氏|さん|先生|様)(?:だ|で[すしあ])/;
const ONE_OF_TWO = /(?:より|うちで|中で|言えば|どち)[^。]*$/;

function isHou(before: string, behind: string): boolean {
  if (/^(?:がた|々)/.test(behind) || /(?:[\p{Script=Han}ァ-ヶ]|おのおの|お)$/u.test(before))
    return false;
  if (/(?:という|と[言云]う|とかいう)$/.test(before))
    return !NAMED.test(before) && IS_BETTER.test(behind);
  if (/(?:おっしゃ|仰しゃ)る$/.test(before)) return false;
  if (/たい$/.test(before)) return /^へ/.test(behind);
  const isOfGuest = GUEST.test(behind);
  // Not ここの and そこの.
  if (/(?<![そこあど])[そこあ]の$/.test(before)) {
    if (isOfGuest || IS_SOMEBODY.test(behind)) return false;
    return TOWARDS.test(behind) || /^(?:が(?!、)|へ|から|より)/.test(behind);
  }
  if (before.endsWith("の")) {
    if (!PERSON.test(before)) return !isOfGuest;
    if (/^が.{0,14}より/.test(behind) || /より[^。]{0,14}$/.test(before)) return true;
    return /[女男]の$/.test(before) && !isOfGuest && /^[へがを]/.test(behind);
  }
  if (STEM_IN_I.test(before)) return false;
  if (/(?:[ただ]|ない|ねえ|[ぬうくすつむるぐぶ])$/.test(before)) {
    if (isOfGuest) return false;
    return (
      /^(?:[がへに]|は[よい])/.test(behind) ||
      TOWARDS.test(behind) ||
      (/(?:ない|ねえ)$/.test(before) && /^で?(?:だ|です|、)/.test(behind))
    );
  }
  if (before.endsWith("い")) {
    if (isOfGuest) return false;
    return /^[がへ]/.test(behind) || !KIND.test(before) || ONE_OF_TWO.test(before);
  }
  if (before.endsWith("な"))
    return (
      behind.startsWith("が") ||
      (/(?:好き|嫌い|得意|必要|まし)な$/.test(before) && /^[をにでへ]/.test(behind))
    );
  return false;
}

/** そのほう or このほう, the better or the other, where the dictionary has その方 as そのかた first. あの方 is a person. */
const THAT_ONE = /^[そこ]の(?=方$)/;

/** How 方, その方 or この方 is read where it is ほう, or null. The furigana and a tap ask it. */
export function readingOfHou(word: string, before: string, behind: string): string | null {
  const front = word === "方" ? "" : THAT_ONE.exec(word)?.[0];
  return front !== undefined && isHou(before + front, behind) ? `${front}ほう` : null;
}
