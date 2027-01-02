/**
 * One spelling, two words: 雨が降り is ふり and バスを降り おり, 金の指輪 きん and 金がない かね. Only what stands around
 * it tells. Each rule names the reading that is given too rarely, and where it stands. What they mend and what they
 * break was counted, see "Two words of one spelling" in docs/reader-lookup-decisions.md.
 */

/** As much as a tap has in front of it. The page has more, and the two have to answer alike. */
const REACH = 15;

interface Rule {
  reading: string;
  /** The word and what stands behind it. */
  text: RegExp;
  /** What stands in front of it in its sentence, and what may not stand there. */
  before?: RegExp;
  notBefore?: RegExp;
}

const NUMBER = "0-9０-９〇一二三四五六七八九十百千万億何数";
const oneOf = (words: string) => `(?:${words.trim().split(/\s+/).join("|")})`;
/** `words`, a particle, and up to `gap` more characters, but no further object, subject or place. */
const withParticle = (words: string, particles: string, gap: number, without = "をが") =>
  new RegExp(`${words}(?:${particles})[^${without}]{0,${gap}}$`);

const OPENED = oneOf(`
  ドアー? とびら 扉 [大裏表木]?戸 雨戸 障子 襖 ふすま [正裏表]?門 窓 まど カーテン シャッター 蓋 ふた フタ 栓 箱 缶 瓶 ビン 袋
  引き?出し ひきだし 金庫 冷蔵庫 トランク スーツケース 鞄 かばん カバン バッグ ケース 包み 鍵 錠 カギ 店 みせ 銀行 食堂 プール 裏口
  マーケット デパート スーパー レストラン 図書館 郵便局 オフィス 穴 孔 籠 かご カゴ ボタン 席`);
const OPEN_HOURS =
  /(?:[0-9０-９〇一二三四五六七八九十何](?:時|分)|半|曜日?|祝日|今日|明日|いつ|遅く|朝|夜)(?:に|なら|から|まで|でも|は|も)[^を]{0,8}$/;
const MEETING = /会|式|展|祭|パーティ|大会/;
const VIEW = oneOf("(?<!水)道 運 運命 視界 前途 未来 展望 眼界 景色 目の前 平野 平地 眺め 眺望");

const WEATHER = oneOf("雨 雪 霰 雹 みぞれ あられ 夕立ち? 灰 大降り 小降り");

const ATTENDED = oneOf(`
  学校 [大小中高]学 [高女]校 塾 学園 幼稚園 保育園 学院 病院 医院 [医職]場 道場 教会 教室 [会商]社 ジム 医者 歯医者 クラス 講座 スクール
  レッスン 図書館 プール 稽古 けいこ 研究所 工場 事務所 役所 [家許] もと ところ 所 トイレ`);

const GIVEN_UP = oneOf(`
  酒 煙草 たばこ タバコ 煙 薬 仕事 勤め 会社 学校 商売 喧嘩 けんか ケンカ 口論 議論 いさかい おしゃべり 冗談 悪戯 いたずら 癖 習慣
  ゲーム 遊び 賭け事 ギャンブル 博打 稽古 練習 勉強 運動 旅行 計画 改革 演奏 踊り 働きすぎ 振り ふり 真似 まね`);
/** 走るの, but 子供が走るのを止める can be とめる. */
const A_DOING = "(?<!行く)[うくすつぬむるぐぶ](?:の|こと|事)";

/** Where 行った is いった behind を, 国境を行った and 山道を行った. */
const A_WAY = oneOf(`
  国境 県境 海道 階段 鉄道 線路 [街車歩国県]道 [山坂夜近裏横脇小本大]道 雪道 海岸 沿岸 海上 廊下 距離 [前後]方 側面 最中 田舎 市中 町中 街中
  途中 中央 人中 人込 雪中 水中 空中 山中 野原 砂漠 大路 小路 往来 先頭 先方 手前 上空 水上 橋上 [駅門]前 構内 境内 [何一二三四五六七八九十]+[里町丁]`);
const DONE =
  `(?:(?!${A_WAY})[一-鿿]{2}|[一-鿿](?:会|式|祭|業|戦|儀|化|権|的|こと)` +
  "|(?!ホーム|コース|ルート|ジャングル|カーブ|レール|トンネル)[ァ-ヶー]{3,})";

const OF_GOLD = oneOf(`
  腕時計 首輪 首飾 指輪 腕輪 耳輪 時計 鎖 延べ? 卵 玉子 メダル カップ 価格 値 相場 玉 箔 糸 冠 王冠 杯 盃 像 仏 鈴 釣 針 箸 匙 スプーン
  ネックレス ブレスレット ペン 眼鏡 縁 額縁 板 棒 塊 斧 鍵 鉱 含有 純度 輪 環 簪 かんざし 煙管 屏風 馬 牛 羊 子牛 鳥 鷲 鶴 鱗 ボタン
  モール 刺繍`);
const METAL = oneOf("銀 銅 鉄 鉛 プラチナ 白金 ダイヤ 真珠 石油 貴金属");

const HOLDS = oneOf(`
  瓶 ビン びん 箱 缶 カン 袋 コップ グラス カップ 杯 盃 皿 鉢 椀 茶碗 ボトル バケツ 樽 桶 壺 つぼ 籠 かご ポケット 財布 金庫 棚 戸棚
  引き?出し 冷蔵庫 タンク 部屋 席 椅子 いす 車 バス 電車 タクシー ベッド トランク 鞄 かばん 容器 胃 腹 銚子 徳利 墓 馬車 井戸 巣
  ケース バッグ 船`);

const SPICY =
  /味|料理|カレー|食|刺激|キムチ|スープ|ソース|からし|辛子|胡椒|こしょう|わさび|舌|ディップ|インド|韓国|[塩飯汁酒麺鍋]|カクテル|ちゃんぽん|ラーメン|うどん|スパイス|漬|甘|鮭|大根|梅干|たれ|タレ/;
/** But 辛いものがある and 辛いものはない are つらい. */
const HOT_FOOD = /^辛い(?:もの|物)(?!が?あ[るりっ]|で(?!も)|だ|は(?:な[いか]|あ))/;
const HARM = oneOf(`
  損害 被害 損失 不便 危害 迷惑 影響 痛手 打撃 恩恵 不利益 損 災害 災難 災い 恩 罰 汚名 不興 傷 誤解 非難 怒り 疑い 苦痛 恥辱 侮辱
  不幸 [害禍難]`);
const AUTHORITY = oneOf(`
  指導 指揮 監督 支配 条件 名 [法] 法律 契約 ライセンス 統治 保護 庇護 管理 協定 規則 許可 主義 政権 方針 政府 理念 制度 前提 約束
  合意 憲法 規定 影響 命令 圧政 号令 仮定 原則 協力 白日`);

const REFUSED = oneOf(`
  提案 批判 抗議 要求 申し?出 申し?入れ 誘惑 敵 敵軍 攻撃 意見 主張 訴え 動議 反対 誘い 挑戦 請求 上告 控訴 異議 願い`);

/** おお before these, where だい is usual before two kanji. */
const BIG_IN_JAPANESE = oneOf(`
  喧嘩 時計 外套 蜘蛛 天井 晦日 金儲 騒ぎ 騒動 忙し 掃除 火事 地震 人数 道具 入道 時代 仕事 所帯 世帯 旦那 芝居 相撲 真面目 威張 急ぎ 笑い 一番 看板 御所 詰め 部屋
  番頭 先生 食い 太刀 広間 風呂敷 欠伸 間違 怪我 慌て 勝負 盃 杯 泥棒 通り 手柄 男 女[^優王流] 声 雨 雪 風 店 川 山 海 空 岩 石
  木 枝 間抜 親分 親方 仕掛 湯 花瓶 暖簾 長持 提灯 松明 焚火 玄関 廊下 番組 年寄 胡坐 姐御 一座 町人 殿様 納屋 大名 吹雪 乗気 土間 陽気
  裾野 尾根 横幅 夕立 酒屋 庄屋 振舞 肌脱 機嫌 喇叭 俎板 薙刀 草鞋 幔幕 曲者 牢 痛 江 井 久保 塚 岡 隈 伴 坪 村 沢 竹 藪 三島 原 田 谷 亀
  沼 笹 虫 錦 椿[^事] 越 番町 獲物 骨折 呑 模様 屏風 椅子 淀 槻 窪 津 倉 林 森[^林] 峰 島 橋 滝 磯 淵 出 炊 己 丹波 妻 伝馬 馬 館 高 平 在家 熊 内 西 鯛 立 板 [^一-鿿]`);
/** お before these, where ご is usual before two kanji. */
const POLITE_IN_JAPANESE = oneOf(`
  返事 提灯 電話 食事 勉強 時間 天気 洋服 料理 掃除 洗濯 手紙 世話 弁当 菓子 役人 役所 役目 医者 座敷 屋敷 稽古 散歩 化粧 元気 愛想 部屋 嬢
  正月 上品 上手 道具 中元 歳暮 節句 座 客 茶 礼 宅 膳 盆 経 札 肉 野菜 豆腐 風呂 月見 花見 相撲 土産 見舞 仕事 仕置 仕立 支度 仲間
  互 隣 子 父 母 兄 姉 様 坊 寺 宮 神 酒 金 湯 辞儀 約束 辛抱 行列 給仕 粗末 達者 大事 大切 大名 代官 殿 遊 目 手 身 前 居 内 家 心
  女中 名前 住居 鉢 若 国 里 杯 盃 口 顔 耳 足 腰 腹 乳 墓 城 蔵 庭 船 馬 駕籠 株 鷹 旗 姫 婆 爺 勝手 台所 人 年 昼 晩 朝 夜 米 餅 汁
  所 陰 影 蔭 徒 見 出 取 立 引 近 早 忙 寒 暑 安 高 好 嫌 若 強 弱 美 恥 懐 詫 噂 尋 願 伺 召 供 伴 側 傍 力 声 詞 言葉 気 隠[^居] 首級 池 林 厨子 小[^憩] 仏壇
  先手 役 太刀 槍 持筒 紋 広 道筋 貸 味方 床几 届 医師 師匠 友達 肴 留守 風邪 廊下 袴 棺 帯 鎧 髪 頤 胸 肌 垢 史 庄 牧 調郡 園 研 奥 品 浜 申 伝
  受 断 叱 逢 慎 辨 著[^書作述] 勤 恵 笑 払 羨 移 聞 問 差 送 越 附 掛 触 備 構 宛 餞 書付 猟 寄 通(?![行知達告過牒]) 返辞 食 旅籠 皇子
  達 吸物 長屋 羽織 羽折 納戸 繰 買 鯨 思召 屋形 望 袖 帷子 迎[^春賓] 額 踏 布団 表医 弓 抱 頼 呼 悦 厩 渡[^海航来]
  雇 模様 調子 位牌 邸 有 [一二三四五六七八九十]`);

/** By the kanji that the word begins with. The first rule that holds is taken. */
const RULES: Record<string, Rule[]> = {
  開: [
    { reading: "ひら", text: /^開け(?!っ)/, before: withParticle(VIEW, "[がはも]", 6) },
    {
      reading: "あ",
      text: /^開け/,
      before: withParticle("(?:目|眼|瞼|まぶた|口|ピアス|ファイル)", "を", 6),
    },
    { reading: "あ", text: /^開け(?!る|ゆ|行|っ)/, before: withParticle(OPENED, "[をもは]", 9) },
    { reading: "あ", text: /^開い(?:た|ている)(?:窓|ドア|扉|戸|門|穴|口|箱)/ },
    {
      reading: "あ",
      text: /^開[いかくこ](?!れ)/,
      before: withParticle(`${OPENED}(?:の[^のをが、]{1,4})?`, "[がはも]|って|なら", 10),
    },
    { reading: "あ", text: /^開[いかくこ](?!れ)/, before: /(?:ひとりで|自然)に$/ },
    { reading: "あ", text: /^開[いか](?!れ)/, before: OPEN_HOURS, notBefore: MEETING },
  ],
  降: [
    {
      reading: "ふ",
      text: /^降[らりるれろっ]/,
      before: withParticle(WEATHER, "[がはもの]|でも|さえ|ばかり|", 9, "をで"),
    },
    { reading: "ふ", text: /^降り(?:に|で|だ|が)/, before: /(?:[こそ]の|ひどい|本|どしゃ)$/ },
  ],
  通: [
    { reading: "かよ", text: /^通い/ },
    {
      reading: "かよ",
      text: /^通(?:う|った|って(?:い?[たる]|い(?:ない|ます)))[^。、をがにへはで]{0,4}(?:学校|大学|高校|塾|学生|生徒|会社)/,
      notBefore: /を[^、]{0,4}$/,
    },
    {
      reading: "かよ",
      text: /^通(?!って(?:行|い[くっ]|来|き))[わうえおっ]/,
      before: withParticle(ATTENDED, "[へに][はも]?", 9, "をがにへ"),
    },
    {
      reading: "かよ",
      text: /^通(?!って(?:行|い[くっ]|来|き))[わうえおっ]/,
      before: /(?:電車|バス|地下鉄|自転車|汽車|徒歩)で$/,
    },
  ],
  止: [
    { reading: "や", text: /^止(?:[むみん]|ま[なずぬ]|めば)/ },
    {
      reading: "や",
      text: /^止(?:め(?:ろ|よう|て(?:くれ|よ|下さ|くださ|お)|た(?:[。！]|$)))/,
      before: /^(?:もう|さあ?|いや|ねえ|おい|でも|だから)?、?$/,
    },
    {
      reading: "や",
      text: /^止め(?![どら処が金役置木])/,
      before: withParticle(`(?:${GIVEN_UP}|${A_DOING})`, "[をは]|なんか|なんて|など", 7, "をがは"),
      notBefore: /[^を]が[^がは、]{1,8}のを/,
    },
    {
      reading: "や",
      text: /^止められな/,
      before: withParticle(`(?:${GIVEN_UP}|${A_DOING})`, "[をは]", 7, "をがは"),
    },
  ],
  行: [
    { reading: "おこな", text: /^行な[わいうえおっ]/ },
    { reading: "おこな", text: /^行った(?:発見|研究|調査|演説|実験|議論|講演|改革|政策)/ },
    {
      reading: "おこな",
      text: /^行っ/,
      before: new RegExp(`${DONE}を(?:[^をがへにてでも、]{0,7}|[^をがへに、]{0,4}[一-鿿]に)$`),
      notBefore: /を(?:見|買い|[^を]*し)に$/,
    },
    { reading: "おこな", text: /^行って(?:い[たるま]|おり)/, before: /何を$/ },
  ],
  入: [
    {
      reading: "はい",
      text: /^入り(?:た[がいくか]|かけ|すぎ|過ぎ|ま[すしせ]|なが)/,
      before: /[^れみきしちりびけ]$|^$/,
      notBefore: /(?:念が|気に)$/,
    },
    { reading: "はい", text: /^入り、/, before: /[にへ]$/, notBefore: /(?:気|堂|悦|[鬼神技])に$/ },
  ],
  出: [{ reading: "で", text: /^出(?:で(?:あ|す|し|は|、)|だ|の(?:人|者|女|男))/, before: /の$/ }],
  // のち is what the dictionary has first.
  後: [
    {
      reading: "あと",
      text: /^後(?![ろられ]|ほど|程)/,
      before: /(?:[のただ]|すぐ|少し|ずっと)$/,
      notBefore: /また$/,
    },
  ],
  街: [{ reading: "がい", text: /^街/, before: new RegExp(`[${NUMBER}]番$`) }],
  臭: [
    {
      reading: "にお",
      text: /^臭い(?:を|は|の(?=[一-鿿す])|も(?!の)|が(?:し|す|あ|漂|残|消|付|つ|立|鼻|[^ぁ-ん、。]))/,
      before: /[のなぁ-んるた]$/,
      notBefore: /(?:が|は|も|と|に|て|ん)$/,
    },
  ],
  退: [
    { reading: "しりぞ", text: /^退け[たてるらよ]/, before: withParticle(REFUSED, "[をはも]", 6) },
    { reading: "ひ", text: /^退[いかきくこ]/, before: /(?:身|兵|軍|陣|手)を$/ },
    {
      reading: "しりぞ",
      text: /^退[いかきくこ](?![鉦口時ゃな]|て(?:く|下|！|!|。|$))/,
      notBefore: /[びちけそこ]$|(?:そこ|ここ)を$|(?:横|脇|わき)[にへ]$/,
    },
  ],
  大: [
    { reading: "だい", text: new RegExp(`^大(?!${BIG_IN_JAPANESE})(?:[一-鿿]{2}|[ァ-ヶー]{2})`) },
  ],
  御: [
    {
      reading: "ご",
      text: new RegExp(`^御(?!${POLITE_IN_JAPANESE})[一-鿿]{2}(?![いきくけげされえりるめ])`),
    },
  ],
  金: [
    { reading: "きん", text: new RegExp(`^金の${OF_GOLD}`) },
    {
      reading: "きん",
      text: new RegExp(
        `^金(?:(?:や|と|、|か|・|も)${METAL}|(?:は|が|も)[^。、]{0,4}(?:${METAL}|金属|元素|採れ|とれ|産|埋|高騰|錆|さび|光|輝)|[をが](?:掘|採|産)|より(?:も)?${METAL}|(?:で|に)(?:メッキ))`,
      ),
    },
    {
      reading: "きん",
      text: /^金[^一-鿿]/,
      before: new RegExp(
        `(?:${METAL}|沈黙|雄弁|純粋な)(?:は|や|と|、|か|・|も|より)$|(?:オンス|カラット|グラム)の$|[月火水木土日][・、]$|砂から$`,
      ),
    },
  ],
  表: [
    { reading: "ひょう", text: /^表(?:す[るれ]|すりゃ|せ[ざしぬず])/ },
    { reading: "あらわ", text: /^表[しすさそせ](?!る)/ },
    {
      reading: "ひょう",
      text: new RegExp(
        `^表(?:の(?:数|値|(?:通り|とおり)(?![にをへはがのも])|[左右上下]|一番|項|行|列|単位|[${NUMBER}])|[1-9１-９Ａ-ＺA-Z]|に(?:示|よ[るれ]|まとめ|載|記|挙)|は[^。]{0,8}示|を(?:参照|作|ご覧|完成))`,
      ),
    },
    {
      reading: "ひょう",
      text: /^表(?:[のはがをにもで、]|から)/,
      before: /(?:次の|[左右]の|下の|[下上]記の|以下の|付属の|ページの|に関する|統計の|計算)$/,
    },
  ],
  形: [{ reading: "かたち", text: /^形[をが]/, before: /[ぁ-ん、]$/ }],
  間: [{ reading: "ま", text: /^間/, before: /[あア][っッ]?と(?:いう|言う|云う)$/ }],
  空: [
    { reading: "から", text: new RegExp(`^空の[^。、]{0,3}${HOLDS}`) },
    {
      reading: "から",
      text: /^空(?:だ|な[のん]|で(?:す|し|あ|は|、|も)|に(?:な[っるり]|す[るれ]|し[たてまよ]|近)|と)/,
      before: new RegExp(
        `${HOLDS}(?:の中)?[はがもを][^はがを。]{0,7}$|(?:ほとんど|殆ど|半分|まるで|中は)$`,
      ),
    },
  ],
  年: [
    {
      reading: "ねん",
      text: new RegExp(
        `^年(?:に|間に)?(?:約|平均|およそ|[上下]半期)?、?[${NUMBER}][,，${NUMBER}]*(?:[回度日万ドル円％%割分冊本人件]|ポンド|パーセント|トン|時間|[ヶか]月|週間)`,
      ),
      notBefore: new RegExp(`[${NUMBER}ご]$`),
    },
  ],
  風: [
    {
      reading: "ふう",
      text: /^風(?:に(?!乗|吹|揺|なび|靡|飛|あた|当|舞|煽|あお|逆|向|流|さら|晒|な[っびり]|ゆ|折|負|散|なく)|で(?:あっ|す|し|、|も|は)|だ|な(?!い)|を(?:し|装|見せ|よそ)|の(?:もの|人|男|女)|が(?:見|あ[るっり])|も(?:な|見)|はな)/,
      before:
        /(?:[こそあど]んな|(?:[こそど]う|ああ)(?:いう|云う|言う|した)|と[いう言云]う|(?:てい|でい|あ)る|た|らない|いない|でもない|変な|妙な|ぬ)$/,
    },
  ],
  側: [
    { reading: "がわ", text: /^側(?!め)/, before: /[一-鿿ァ-ヶー]$/, notBefore: /[君侍]$/ },
    {
      reading: "がわ",
      text: /^側(?:[^一-鿿め]|$)/,
      before:
        /(?:どちらか?|どっち|向こう|むこう|こちら|こっち|あちら|そちら|[左右両東西南北表裏内外片]側?|敵|味方|相手|彼ら)の?$/,
    },
    { reading: "がわ", text: /^側に(?:つ(?:[くきけこ]|いた)|回|まわ)/ },
    {
      reading: "がわ",
      text: /^側(?:は|が|を|から|になる|の(?:人|立|精))/,
      before: /(?:する|した|れる|ている)$/,
    },
  ],
  値: [
    {
      reading: "ね",
      text: /^値/,
      before: /(?:[高安]い|法外な|[いよ]い|良い|手頃な|[商売]品の|土地の|株の|言い)$/,
    },
    {
      reading: "ね",
      text: /^値(?:を(?:つけ|付け|下げ|上げ|まけ|決め|聞|吊|釣|ふっか)|が(?:上が|下が|高|安|張|はる|つ[いく]|出|落)|で(?:売|買)|は(?:高|安|上|下|張)|も(?:高|安|張|上|下))/,
    },
  ],
  種: [
    { reading: "しゅ", text: /^種の(?:起源|保存)/ },
    { reading: "しゅ", text: /^種の(?!皮|殻|粒|袋|中|周|まわ|芽)/, before: /[こそあど]の$/ },
    {
      reading: "しゅ",
      text: new RegExp(`^種の[一-鿿ァ-ヶー]`),
      before: new RegExp(`(?:ある|つの|同じ|[${NUMBER}各新]|多くの|[す全]べての|別の|他の)$`),
    },
    { reading: "しゅ", text: /^種[はがを](?:絶滅|進化)/ },
  ],
  額: [
    { reading: "がく", text: /^額に(?:入れ|収め|納め|はめ)/ },
    {
      reading: "がく",
      text: /^額/,
      before:
        /(?:お金|金|年金|借金|給料|税|保険|賞金|寄付|予算|損害|売り?上げ|使った|支払[うっいた]{1,2}|一定|合計|見込み|免責|貯金|収入|賠償|投資|取引|被害|負債|総)の?$/,
    },
    {
      reading: "がく",
      text: /^額(?!に|から|が広|の)/,
      before:
        /(?:大き|かなり|わずか|僅か|莫大|膨大|巨大|相当|少|多|適切|十分|必要|ばく大|法外)(?:な|い|の)$/,
    },
    { reading: "がく", text: /^額に(?:達|のぼ|上[っる]|応)/ },
  ],
  熟: [{ reading: "じゅく", text: /^熟[しすせさ]/, notBefore: /を[^を]{0,4}$/ }],
  若: [{ reading: "わか", text: /^若く/, before: /[ぁ-ん]$/, notBefore: /[のが]$/ }],
  辛: [],
  被: [{ reading: "こうむ", text: /^被[らりるれろっ]/, before: withParticle(HARM, "[をはも]", 6) }],
  的: [
    {
      reading: "まと",
      text: /^的(?:[をにはがかもだ]|で(?:あ|す|し)|の(?:中|真|近|前|外))/,
      notBefore: /[一-鿿ァ-ヶーA-Za-z]$/,
    },
  ],
  床: [
    {
      reading: "とこ",
      text: /^床(?:に(?:入|はい|就|つ[いくか]|臥)|を(?:離れ|敷|しい|取|とっ|上げ|あげ|たた|畳|延べ|並べ)|から(?:起|出|離)|の中|へ入|上げ|[にへ]もぐ)/,
    },
  ],
  下: [{ reading: "もと", text: /^下(?:に|で|、|を離)/, before: new RegExp(`${AUTHORITY}の$`) }],
};

/**
 * How the kanji is read that `word` begins with, if what stands around it tells another word than the usual one, or
 * null. The furigana and a tap ask it.
 */
export function readingInPlace(word: string, before: string, behind: string): string | null {
  const rules = RULES[word[0]];
  if (!rules || /[\u4e00-\u9fff々]/.test(word.slice(1))) return null;
  const text = word + behind;
  const near = /[^。！？!?「」『』\n]*$/.exec(before.slice(-REACH))![0];
  if (HOT_FOOD.test(text)) return null;
  // 辛くも is からくも, by a hair, and 世智辛い せちがらい.
  if (/^辛くも(?![なあ])|^辛くして(?:くだ|下|ほし|欲し)/.test(text) || /世[智知]$/.test(near))
    return null;
  // 辛い is からい only where something to eat is near.
  if (/^辛[いくかけさそ]/.test(text)) return SPICY.test(near + text.slice(0, 10)) ? null : "つら";
  const rule = rules.find(
    (r) => r.text.test(text) && (r.before?.test(near) ?? true) && !r.notBefore?.test(near),
  );
  return rule?.reading ?? null;
}

/** Whether a rule is there for what `word` begins with, before the text around it is taken together. */
export const mayBeReadByPlace = (word: string) => word[0] in RULES;
