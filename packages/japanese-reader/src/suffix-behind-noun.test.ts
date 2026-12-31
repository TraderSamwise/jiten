/** JTN-263: which word a kanji alone is right behind another word, 中 in 会議中に and 店 in 昨日店に. */
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { applyResolvedBookmarkHighlightsToHtml } from "./bookmarks";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
} from "./furigana";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";
import {
  frontOfKanji,
  isNameAndKun,
  mayBeSuffixAndMore,
  readingAsSuffix,
  type Front,
  type FrontKind,
} from "./suffix-behind-noun";
import type { LookupResult } from "./types";

const open = (path: string): ReaderSqlDb => {
  const db = new Database(path, { readonly: true });
  return {
    getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
      db.prepare(sql).all(...params) as T[],
    getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
      (db.prepare(sql).get(...params) as T) ?? null,
  };
};

describe("what stands in front of a kanji", () => {
  const words: Record<string, FrontKind> = {
    彼女: "pronoun",
    僕: "pronoun",
    吾: "pronoun",
    後: "adverb",
    会議: "word",
    昨日: "adverb",
    その日: "word",
    木: "word",
    何: "adverb",
    勤務時間: "word",
    三人: "word",
    場合: "word",
    その年: "word",
    中: "adverb",
    今: "adverb",
    山中: "word",
    正月: "word",
    夜中: "adverb",
  };
  const front = (before: string) => frontOfKanji(before, "店", (word) => words[word] ?? null);

  it.each([
    ["長い会議", "noun"],
    ["新しいスマホ", "noun"],
    ["勤務時間", "noun"],
    ["昨日", "adverb"],
    ["鈴木", null],
    ["式後", "adverb"],
    ["山中", null],
    ["田中", null],
    ["今", "adverb"],
    ["夜中", "adverb"],
    ["雨の中", "adverb"],
    ["会議中", "adverb"],
    ["正月", null],
    ["その日", null],
    ["三時間", null],
    ["３ヶ月", null],
    ["８歳", null],
    ["五", null],
    ["何", null],
    ["二時ノ", null],
    ["えっと・・・", null],
    ["それはーー", null],
    ["５メートル", "count"],
    ["数メートル", "count"],
    ["最低三人", "count"],
    ["この場合", null],
    ["その年", null],
    ["バックス・ロウ", "noun"],
    ["静かに", null],
    ["", null],
    ["昨日の彼女", "pronoun"],
    ["僕", "pronoun"],
    ["健吾", null],
  ])("%s", (before, expected) => {
    expect(front(before)).toBe(expected);
  });

  it.each<[Front, string, boolean]>([
    ["noun", "店", true],
    ["adverb", "店", false],
    [null, "店", false],
    ["count", "分", true],
    ["count", "上", false],
    ["pronoun", "時", false],
    ["pronoun", "側", true],
  ])("a %s has the suffix %s behind it: %s", (front, kanji, isSuffix) => {
    expect(readingAsSuffix("", kanji, front, "読み")).toBe(isSuffix ? "読み" : null);
  });

  it("a suffix may go on in a particle or たち, and not in okurigana", () => {
    for (const word of ["中には", "中の人", "時には", "君たち", "側から", "後に"])
      expect(mayBeSuffixAndMore(word, "")).toBe(true);
    const words = [
      "下さい",
      "大いに",
      "上がり",
      "生まれ",
      "分の",
      "後で",
      "分からない",
      "間に合う",
    ];
    for (const word of [
      ...words,
      "間もない",
      "後を絶たない",
      "生で",
      "生もの",
      "上から目線",
      "時として",
      "主に",
      "品もの",
      "間の抜けた",
    ])
      expect(mayBeSuffixAndMore(word, "")).toBe(false);
    expect(mayBeSuffixAndMore("後で", "も")).toBe(true);
  });
});

describe("what stands in front of 君", () => {
  const words: Record<string, FrontKind> = {
    行中: "rare",
    合唱: "word",
    研修: "word",
    部下: "word",
    下田: "rare",
    先輩: "word",
    月: "word",
    授業: "word",
    高校生: "word",
    生活: "word",
    春日: "rare",
    晩春: "word",
    昨晩: "adverb",
    産日: "rare",
    本朝: "word",
    朝日: "word",
    会議: "word",
    決定: "word",
    定日: "rare",
    出産: "word",
    日越: "rare",
    み中: "rare",
    末: "word",
    後: "adverb",
    旅行: "word",
    二十: "word",
    中: "adverb",
    前: "adverb",
    又: "adverb",
    山中: "rare",
    越前: "rare",
    正月: "word",
    望月: "word",
    昨日: "adverb",
    万一: "adverb",
    正直: "adverb",
    内: "adverb",
    誠: "adverb",
    今: "adverb",
    之: "word",
    一: "word",
    五: "word",
    三人: "word",
    学校: "word",
    俺: "pronoun",
    彼女: "pronoun",
    吾: "pronoun",
  };
  const front = (before: string) => frontOfKanji(before, "君", (word) => words[word] ?? null);

  it.each([
    ["は隆", "noun"],
    ["浩之", "noun"],
    ["竹内", "noun"],
    ["健一", "noun"],
    ["は誠", "noun"],
    ["田中", "noun"],
    ["山中", "noun"],
    ["越前", "noun"],
    ["望月", "noun"],
    ["雨の中", "adverb"],
    ["会議中", "adverb"],
    ["正月", "adverb"],
    ["は又", "adverb"],
    ["俺", "pronoun"],
    ["昨日の彼女", "pronoun"],
    ["健吾", "noun"],
    ["ご飯何", "adverb"],
    ["昨日", "adverb"],
    ["万一", "adverb"],
    ["正直", "adverb"],
    ["は今", "adverb"],
    ["食事前", "adverb"],
    ["その日", "adverb"],
    ["今日山中", "noun"],
    ["昨日越前", "noun"],
    ["昨晩春日", "noun"],
    ["昨日田中", "noun"],
    ["鈴木美月", "noun"],
    ["昨日授業中", "adverb"],
    ["高校生活中", "adverb"],
    ["昨日推活中", "adverb"],
    ["合唱祭中", "adverb"],
    ["研修会月", "adverb"],
    ["早稲田中", "adverb"],
    ["隅田川中", "adverb"],
    ["昨日竹中", "noun"],
    ["部下田中", "noun"],
    ["山本朝日", "noun"],
    ["会議決定日", "adverb"],
    ["出産日", "adverb"],
    ["昨晩出産日", "adverb"],
    ["旅行中", "adverb"],
    ["昼休み中", "adverb"],
    ["は式後", "adverb"],
    ["広末", "noun"],
    ["昨日俺", "pronoun"],
    ["正直俺", "pronoun"],
    ["多分今", "adverb"],
    ["は二十", null],
    ["は五", null],
    ["三人", null],
    ["三時間", null],
    ["ある", null],
  ])("%s", (before, expected) => {
    expect(front(before)).toBe(expected);
  });

  it("begins no word with the end of a name", () => {
    expect(isNameAndKun("太", "郎君")).toBe(true);
    expect(isNameAndKun("、", "郎君")).toBe(false);
    expect(isNameAndKun("𠮷", "夫君")).toBe(true);
    expect(isNameAndKun("御", "夫君")).toBe(false);
    expect(isNameAndKun("学生", "諸君")).toBe(false);
    expect(isNameAndKun("", "博君", true)).toBe(true);
    expect(isNameAndKun("", "犬君", true)).toBe(false);
  });
});

describe.skipIf(!hasBothDbs)("a kanji alone behind another word", () => {
  const dict = hasBothDbs ? open(DICT_DB_PATH) : null!;
  const ext = hasBothDbs ? open(EXT_DB_PATH) : null!;
  const kanji = { all: true, chars: new Set<string>() };
  const all = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };

  /** The reading of the kanji behind the | in a tap, in automatic and in word mode. */
  const tapped = async (marked: string) => {
    const at = marked.indexOf("|");
    const answers = [autoLookupWithOffset, smartLookupWithOffset].map(async (lookup) => {
      const [found] = await lookup(marked.replace("|", ""), at, dict, ext);
      return `${found?.matchedText} ${found?.entries[0]?.kana[0]?.text}`;
    });
    return Promise.all(answers);
  };
  const page = (marked: string, showNames = false) =>
    render(`<p>${marked.replace("|", "")}</p>`, showNames);
  const render = async (html: string, showNames = false) => {
    const settings = {
      ...defaultReaderFuriganaSettings,
      showNames,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: all },
    };
    const surfaces = extractSurfacesFromHtml(html, kanji);
    const shown = { includeNames: showNames, includeCounters: false };
    const found = await resolveFuriganaBatch(surfaces, dict, ext, shown);
    return applyFuriganaToHtml(html, new Map(Object.entries(found)), kanji, settings);
  };
  const expectBoth = async (marked: string, reading: string) => {
    const literal = marked[marked.indexOf("|") + 1];
    expect(await tapped(marked)).toEqual([`${literal} ${reading}`, `${literal} ${reading}`]);
    const ruby = `<ruby>${literal}<rt>${reading}</rt></ruby>`;
    for (const names of [false, true]) expect(await page(marked, names)).toContain(ruby);
  };

  it.each([
    ["会議|中に寝た。", "ちゅう"],
    ["ダイエット|中なの？", "ちゅう"],
    ["トム|君が来た。", "くん"],
    ["佐藤|君、宿題やった？", "くん"],
    ["一太郎|君は笑った。", "くん"],
    ["健二|君が来た。", "くん"],
    ["純|君と話した。", "くん"],
    ["今日は博|君と話した。", "くん"],
    ["田中|君は上手だ。", "くん"],
    ["昨日田中|君と話した。", "くん"],
    ["先輩田中|君を呼んで。", "くん"],
    ["鈴木美月|君が来た。", "くん"],
    ["山中|君は上手だ。", "くん"],
    ["望月|君は上手だ。", "くん"],
    ["竹中|君が来た。", "くん"],
    ["春日|君に聞く。", "くん"],
    ["田中葉月|君に会った。", "くん"],
    ["越前|君に聞く。", "くん"],
    ["會議|中に寝た。", "ちゅう"],
    ["予算|内でおさめる。", "ない"],
    ["勤務時間|内に終える。", "ない"],
    ["経営者|側の意見だ。", "がわ"],
    ["試合|後、彼は泣いた。", "ご"],
    ["日米|間の戦争だ。", "かん"],
    ["ステージ|上で泣いた。", "じょう"],
    ["ウクライナ|人ですか。", "じん"],
    ["フランス語|力は伸びない。", "りょく"],
  ])("is a common suffix behind a noun: %s", expectBoth);

  it.each([
    ["ブラジル|戦は明日だ。", "せん"],
    ["観光|者が増えた。", "しゃ"],
    ["新しいスマホ|代に消えた。", "だい"],
    ["トヨタ|車を運転する。", "しゃ"],
    ["フォード|社の車だ。", "しゃ"],
    ["歌舞伎|界では有名だ。", "かい"],
    ["サイト|名が長い。", "めい"],
    ["ハンガリー|産の果物だ。", "さん"],
  ])("is a rare one where the usual word is read kun: %s", expectBoth);

  it.each([
    ["スマホ|代高いね。", "だい"],
    ["ホテル|側説明した。", "がわ"],
    ["トヨタ|車購入した。", "しゃ"],
    ["ブラジル|戦先発が決まる。", "せん"],
    ["鈴木|様到着しました。", "さま"],
    ["チョコ|味食べたい。", "あじ"],
  ])("is the same before another kanji: %s", expectBoth);

  it.each([
    ["昨日|君言ったよね。", "きみ"],
    ["今度|店行こうよ。", "みせ"],
    ["結局|金払うのは俺だ。", "かね"],
    ["去年|兄結婚した。", "あに"],
    ["昨日|店に行った。", "みせ"],
    ["最近|車を買った。", "くるま"],
    ["昨夜|君は遅かった。", "きみ"],
    ["その日|家にいた。", "いえ"],
    ["午前中|家にいた。", "いえ"],
    ["この場合|人は死ぬ。", "ひと"],
    ["その年|君は生まれた。", "きみ"],
    ["正月|店は閉まる。", "みせ"],
    ["正月|君は来た。", "きみ"],
    ["午前中|君は寝ていた。", "きみ"],
    ["今日授業中|君は寝ていた。", "きみ"],
    ["今日中|君に会いたい。", "きみ"],
    ["出産日|君はそばにいた。", "きみ"],
    ["海外旅行中|君に会えない。", "きみ"],
    ["人混みの中|君を見つけた。", "きみ"],
    ["あの日|君に会わなければ。", "きみ"],
    ["元日|君は何をしていた。", "きみ"],
  ])("is the usual word behind an adverb or a time: %s", expectBoth);

  it.each([
    ["抹茶|味にする。", "あじ"],
    ["返信|気は進まない。", "き"],
    ["スマホ|字は小さい。", "じ"],
    ["空港|等で売る。", "など"],
    ["小川|様は元気だ。", "さま"],
    ["二年|前に死んだ。", "まえ"],
    ["戦争|前は静かだった。", "まえ"],
    ["負け犬|女は嫌だ。", "おんな"],
    ["飛脚|男が走る。", "おとこ"],
    ["料理|場は狭い。", "ば"],
    ["ゴム|袋を持つ。", "ふくろ"],
    ["今日の江戸|表は静かだ。", "おもて"],
    ["校舎|裏を歩く。", "うら"],
    ["カバン|重すぎる。", "おも"],
    ["返却|日は明日だ。", "ひ"],
  ])("stays the usual word where the suffix is not meant: %s", async (marked, reading) => {
    const literal = marked[marked.indexOf("|") + 1];
    expect(await page(marked)).toContain(`<ruby>${literal}<rt>${reading}</rt></ruby>`);
    for (const answer of await tapped(marked))
      if (answer.startsWith(`${literal} `)) expect(answer).toBe(`${literal} ${reading}`);
  });

  it.each([
    ["部屋|中を探す。", "じゅう"],
    ["学校|中が知っている。", "じゅう"],
    ["アメリカ|中を旅する。", "じゅう"],
    ["この冬|中、雪だった。", "じゅう"],
    ["来月|中、休みます。", "ちゅう"],
    ["休暇|中に会う。", "ちゅう"],
    ["ただいま開店|中です。", "ちゅう"],
    ["越冬|中のツバメを見た。", "ちゅう"],
    ["昨日|中に入った。", "なか"],
  ])("中 is じゅう all over a place or a season, and else ちゅう: %s", async (marked, reading) => {
    const ruby = `<ruby>中<rt>${reading}</rt></ruby>`;
    for (const names of [false, true]) expect(await page(marked, names)).toContain(ruby);
    for (const answer of await tapped(marked))
      if (answer.startsWith("中 ")) expect(answer).toBe(`中 ${reading}`);
  });

  it("夏中 is なつじゅう, and not げちゅう of monks", async () => {
    expect(await tapped("彼は|夏中ずっといた。")).toEqual(["夏中 なつじゅう", "夏中 なつじゅう"]);
    expect(await page("彼は|夏中ずっといた。")).toContain("<rt>なつじゅう</rt>");
  });

  it("中 has no kana of its own behind a noun", async () => {
    const ruby = "<ruby>中<rt>ちゅう</rt></ruby>";
    expect(await page("休暇|中には会えない。")).toContain(`${ruby}には`);
    expect(await page("旅行|中ずっと寝た。")).toContain(`${ruby}ずっと`);
    expect(await page("箱の|中には何もない。")).toContain("<rt>なか</rt>");
    for (const text of ["来月|中ごろに引っ越す。", "商店街|中ほどにある。", "後半|中だるみした。"])
      expect(await page(text)).toContain("<ruby>中<rt>なか</rt></ruby>");
  });

  it.each([
    ["江戸|中の人が知る。", "じゅう"],
    ["服役|中の人に会う。", "ちゅう"],
    ["休暇|中には会えない。", "ちゅう"],
    ["会議|中でも食べる。", "ちゅう"],
    ["試合|時には雨だった。", "じ"],
    ["結婚|後でも頼る。", "ご"],
    ["観客|側から声がした。", "がわ"],
    ["彼女|側から断った。", "がわ"],
    ["スミス|家の人に会う。", "け"],
    ["小林|君たちは来た。", "くん"],
    ["健一|君たちは来た。", "くん"],
  ])("is no expression that begins with the suffix of a noun: %s", expectBoth);

  it.each([
    ["人の|中の人だ。", "中の人 なかのひと"],
    ["昨日|君たちに会った。", "君たち きみたち"],
    ["僕|君たちを忘れない。", "君たち きみたち"],
    ["結局私|君たちに会えた。", "君たち きみたち"],
    ["彼女|時には厳しい。", "時には ときには"],
    ["お電話|下さい。", "下さい ください"],
    ["この説明、意味|分からないよ。", "分からない わかる"],
    ["設立|間もない会社だ。", "間もない まもない"],
    ["夏場|主に売れる。", "主に おもに"],
    ["電車|間に合った？", "間に合った まにあう"],
    ["被害|後を絶たない。", "後を絶たない あとをたたない"],
    ["寒気|大いに減ず。", "大いに おおいに"],
  ])("but is one elsewhere: %s", async (marked, expected) => {
    expect(await tapped(marked)).toEqual([expected, expected]);
  });

  it("leaves a verb behind a noun whole on the page", async () => {
    expect(await page("この説明、意味|分からないよ。")).toContain(
      "<ruby>分<rt>わ</rt></ruby>からない",
    );
    expect(await page("設立|間もない会社だ。")).toContain("<ruby>間<rt>ま</rt></ruby>もない");
  });

  it("answers the kana behind the suffix by themselves", async () => {
    expect(await tapped("休暇中|には会えない。")).toEqual(["には には", "には には"]);
    expect(await tapped("江戸中の|人が知る。")).toEqual(["人 ひと", "人 ひと"]);
  });

  it("後に is ご and に on a tap behind a noun, as on the page", async () => {
    expect(await tapped("日本に帰国|後に会った。")).toEqual(["後 ご", "後 ご"]);
    expect(await tapped("日本に帰国後|に会った。")).toEqual(["に に", "に に"]);
    expect((await tapped("荷物|後で取りに行く。"))[0]).toBe("後で あとで");
    const found: LookupResult[] = [];
    const around = { prefix: "日本に帰国", suffix: "会った。", extendedDb: ext };
    await selectionLookup("後に", dict, (result) => found.push(result), around);
    // As behind 二日: the two first, and のちに below them.
    expect(found.map(({ matchedText }) => matchedText)).toEqual(["後", "に", "後に"]);
  });

  it("is ご over 後 before に, but あと in 後で", async () => {
    expect(await page("日本に帰国|後に会った。")).toContain("<ruby>後<rt>ご</rt></ruby>に");
    expect(await page("荷物|後で取りに行く。")).toContain("<ruby>後<rt>あと</rt></ruby>で");
  });

  it.each([
    ["最低三人|店に来る。", "みせ"],
    ["三段|下に置く。", "した"],
    ["５メートル|上に鳥がいる。", "うえ"],
    ["５キロ|車を走らせた。", "くるま"],
    ["２ページ|分を読む。", "ぶん"],
    ["百円|札を出す。", "さつ"],
  ])("is a suffix behind a count only where it is one of counts: %s", expectBoth);

  it("is ちゅう and しょう behind an adverb and before a kanji", async () => {
    expect(await tapped("今週|中提出してください。")).toEqual(["中 ちゅう", "中 ちゅう"]);
    expect(await tapped("比較的|小範囲の地域。")).toEqual(["小 しょう", "小 しょう"]);
  });

  it("leaves what is behind a number to the counters", async () => {
    expect(await tapped("鳥が数|羽窓にとまる。")).toEqual(["羽 わ", "羽 わ"]);
    expect(await tapped("何|社製ですか。")).toEqual(["社 しゃ", "社 しゃ"]);
  });

  it("is marked where that suffix was saved", async () => {
    const marked = async (id: number, text: string) => {
      const list = { version: "1", hasEntryId: (candidate: number) => candidate === id };
      const html = await applyResolvedBookmarkHighlightsToHtml(dict, `<p>${text}</p>`, list);
      return html.includes("bookmarked-word");
    };
    const [chuu, kun] = [1620400, 1247260];
    expect(await marked(chuu, "会議中に寝た。")).toBe(true);
    expect(await marked(kun, "トム君が来た。")).toBe(true);
    expect(await marked(chuu, "家の中に入る。")).toBe(false);
  });

  it("does not look over the end of a line", async () => {
    for (const html of [
      "<p>最後のダンス<br/>君と踊る。</p>",
      "<ul><li>ダンス</li><li>君と踊る。</li></ul>",
      "<h2>ダンス</h2><p>君と踊る。</p>",
    ])
      expect(await render(html)).toContain("<ruby>君<rt>きみ</rt></ruby>");
    expect(await render("<p><b>トム</b>君が来た。</p>")).toContain("<ruby>君<rt>くん</rt></ruby>");
  });

  it("is じょう for 上 behind an adverb and before a kanji", async () => {
    expect(await tapped("実際|上考えられない。")).toEqual(["上 じょう", "上 じょう"]);
  });

  it("leaves 御 behind a noun as it was", async () => {
    expect(await tapped("日光|御修営は終わった。")).toEqual(["御 ご", "御 ご"]);
  });

  it("leaves a word of the dictionary whole", async () => {
    expect((await tapped("日本|人は多い。"))[0]).toBe("日本人 にほんじん");
    expect(await page("一日|中寝た。")).toContain("<ruby>一日中<rt>いちにちじゅう</rt></ruby>");
  });

  it("is the same in a drag", async () => {
    const found: LookupResult[] = [];
    await selectionLookup("会議中に", dict, (result) => found.push(result), {
      prefix: "長い",
      suffix: "寝た。",
      extendedDb: ext,
    });
    const shown = found.map(({ matchedText, entries }) => [matchedText, entries[0]?.kana[0]?.text]);
    expect(shown).toContainEqual(["中", "ちゅう"]);
  });
});
