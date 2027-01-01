/**
 * Whether 方 alone is ほう, a side or the one of two, or かた, a person or a way. Both are N5 and own the kanji, so only
 * what stands around it tells. Measured on all places of Tatoeba and read in the books, see reader-lookup-decisions.md.
 */

/** What a tap has in front of it. The page has more, and the two have to answer alike. */
const REACH = 15;

/** 弾き方 is かた behind any stem, and in い the verbs have to be named: 笑い方, but 高い方. */
const STEM_IN_I =
  /[歌唄笑飼扱使買習洗言云思違戦闘払食吸縫問装舞向狙酔誘争競拾会逢合結伝従追願疑救祓奪補養雇償覆敬慕漂繕用率請匂]い$|(?:しま|あつか|つか|あしら|ふるま|もら|なら|はら|たたか|味わ|あじわ|[手て]つだ|(?<![ぁ-ん])か)い$/;
/** Who can only be a person there: 男性の方, 近眼の方, 五人の方, カナダの方, お急ぎの方, and the lady お市の方. */
const PERSON = new RegExp(
  `(?:${[
    "男性|女性|家族|身内|婦人|主婦|妊婦|皆さん|みなさん|皆様|相手|お市|(?<!彼)[女男]",
    "(?:患|記|読|学|医|当|望|募|加|任|係|用|席|聴|行|齢|業)者|[社会店議役定職全委]員|[医教護]師|弁護士|担当|係|先生|お?客様?|生徒|学生|新入生|警察官|秘書|通訳",
    "選手|株主|教徒|報道陣|バイト|ボランティア|スタッフ|ガイド|ファン|ネイティブ|ムスリム",
    "年寄り|年配|高齢|未成年|[初は]じめて|近眼|敏感肌|初診|妊娠中|在住|応募|賛成|反対|希望|未満|以上|以下|以外|次",
    "[0-9０-９一二三四五六七八九十百千数何](?:人|名|歳|才|代|番)|生まれ|育ち|外国人?|[ァ-ヶー本国米英]人",
    "多く|全て|すべて|大勢|おおぜい|ほとんど|大半|一部|一般|(?<!その)他|ほか|別|どこ|近所|地元|貴社|国籍|出身",
    "日本|中国|韓国|台湾|インド|アメリカ|米国|カナダ|イギリス|英国|フランス|ドイツ|イタリア|スペイン|ロシア|ギリシャ|ハンガリー|フィンランド|アラブ|ヨーロッパ|ブラジル|メキシコ|オーストラリア",
    "お(?:店|連れ|越し|急ぎ|持ち|困り|住まい|待ち|泊ま?り|探し|並び|使い|悩み|考え|勤め|吸い|若い)",
    "ご(?:存じ|近所|関係者?|利用|希望|家族|参加|来店|来場|予約|購入|登録|年配|高齢)",
  ].join("|")})の$`,
);
/** こちらの方は娘さんですか, but こちらの方が安い. */
const THIS_ONE = /[こそあど]ちらの$/;
const SAID_OF_ONE = /^(?:は|も|です|でし|で[はも、。]|、|。|？|って)/;
/** What is said of a person, 方がお見えになる, and not 方がおもしろい or 後ろの方にいる. */
const POLITE =
  "お(?:見え|越し|会い|目に|いで|られ|ら[れず]|話し|待ち|帰り|電話|持ち|亡|着き|泊ま|立ち|住まい|客|願い|急ぎ|困り)|ご(?!ざ)|会[いっ]|よろしく";
const GUEST = new RegExp(
  `^(?:に(?:${POLITE})|[がはもで]?、?(?:${POLITE}|いらっしゃ|いらし|来(?:られ|まし|た|場)|出て来|見え(?:まし|てい|た)|どなた|誰|い(?:ませ|れば|る|た[。らの]|ます|まし)|立ち寄|参加|亡くな|立って|手を[挙上]))`,
);
/** Somebody does it, or it is done for him: 方が教えてくれた, 方に手紙を書く. */
const ACTS =
  /^(?:が[^。、]{0,12}(?:くれ[たまて]|くださ|下さ|書か|講演|案内|薦め)|に(?:は?、?お?礼|出会|贈|送|伺|聞い|渡|手紙|感謝|最適|安心|良い|お?電話|代わ|インタビュー|プレゼント|もれなく))/;
/** Said politely of a person: 送っていただいた方, 障害のある方. */
const RESPECT =
  /(?:いただ[いけ]た|頂いた|(?:くださ|下さ)った|おられる|[なこ]られた|(?:お世話に|お[^。、]{1,4}に)なった|(?:障害|経験|興味|関心|ご[一-鿿]{2}|お[一-鿿]+[いりち])[のが]ある|ができる)$/;
/** 方が早い, also behind という and a person. */
const IS_BETTER =
  /^が、?(?:い[いか]|良|よ[いかさ]|よろし|宜し|まし|マシ|早|速|手っ取り|多|少な|安|高|大き|小さ|[長短暑寒重軽]い|おいし|美味し|楽|気楽|気が楽|好[きま]|得|強|賢|簡単|嬉|うれし|助か|ありがた|ずっと|もっと|はるか|おかし|無理|一層|いっそう|まだ)/;
const NAMED = /(?:さん|様|さま|氏|くん|君)(?:と(?:か)?(?:いう|言う|云う))$/;
/** Of a person, いい方です. */
const KIND =
  /(?:いい|よい|良い|若い|美し|可愛|かわい|優し|やさし|柔らか|素晴らし|偉|えら|怖|こわ|ひど|正し|激し)い?$|お\p{Script=Han}+い$/u;
/** 有名な方が. */
const KIND_IN_NA =
  /(?:有名|親切|丁寧|不自由|立派|素敵|元気|熱心|上品|大切|真面目|まじめ|きれい|綺麗|いろいろ|色々|さまざま|様々)な$/;
/** 好きな方を取る, 残った方を食べる. */
const CHOOSES = /^を(?:選|えら|取[っりる]|とっ|食べ|買[っいう])/;
/** 音の来る方を見る and その方に向かう. */
const TOWARDS =
  /^(?:を(?:見|み[たてる]|(?:じっと|ちらりと|チラリと|ジロリと)見|向|振|指|眺|睨|覗)|[にへ](?:向|近|走|進|歩|目を|顔を|視線))/;
/** その方が長良川博士です. */
const IS_SOMEBODY =
  /^が[^、。]{0,10}(?:博士|氏|さん|先生|様|[父母]|社長|主人|夫人)(?:だ|で[すしあ]|な)/;
const ONE_OF_TWO = /(?:より|うちで|中で|言えば|どち)[^。]*$/;

function isHou(front: string, behind: string): boolean {
  const before = front.slice(-REACH);
  if (/^(?:がた|々|たち|達)/.test(behind)) return false;
  if (
    /(?:[\p{Script=Han}ァ-ヶ]|おのおの|お|[そこ]なた|あんた|あの|(?:[どこそあろ]ん|色ん|亡くなっ)[なた])$/u.test(
      before,
    )
  )
    return false;
  if (STEM_IN_I.test(before) || /(?:おっしゃ|仰しゃ)る$/.test(before)) return false;
  const isBetter = IS_BETTER.test(behind);
  if (/(?:という|と[言云]う|とかいう)$/.test(before)) return !NAMED.test(before) && isBetter;
  if (/たい$/.test(before)) return /^へ/.test(behind);
  const isSide = isBetter || TOWARDS.test(behind);
  const isPerson = GUEST.test(behind) || ACTS.test(behind);
  // Not ここの and そこの.
  if (/(?<![そこあど])[そこ]の$/.test(before))
    return (
      isSide ||
      (!isPerson &&
        !IS_SOMEBODY.test(behind) &&
        /^(?:が(?!、)|へ|から(?!お?電話|伺)|より)/.test(behind))
    );
  if (PERSON.test(before)) {
    if (isSide || /^(?:へ(?!の)|が.{0,14}より)/.test(behind) || /より[^。]{0,14}$/.test(before))
      return true;
    return /[女男]の$/.test(before) && !isPerson && /^[がを]/.test(behind);
  }
  if (THIS_ONE.test(before) && SAID_OF_ONE.test(behind)) return false;
  if (before.endsWith("の")) return isSide || !isPerson;
  if (isPerson && !isSide) return false;
  if (CHOOSES.test(behind)) return true;
  if (/(?:[ただ]|ない|ねえ|[ぬうくすつむるぐぶ])$/.test(before)) {
    if (RESPECT.test(before)) return isBetter;
    return (
      isSide ||
      /^(?:[がへ]|は[よい]|に(?!は))/.test(behind) ||
      (/[うくすつむるぐぶ]$/.test(before) && behind.startsWith("には")) ||
      (/(?:ない|ねえ)$/.test(before) && /^で?(?:だ|です|、)/.test(behind))
    );
  }
  if (before.endsWith("い"))
    return /^[がへ]/.test(behind) || !KIND.test(before) || ONE_OF_TWO.test(before);
  if (KIND_IN_NA.test(before)) return isBetter;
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
