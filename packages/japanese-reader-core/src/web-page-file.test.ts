import { describe, expect, it } from "vitest";
import { webPageFileToText } from "./web-page-file";

const page = (body: string, head = "<title>駅</title><style>p { color: red }</style>") =>
  `<!DOCTYPE html>\n<html lang="ja">\n<head>${head}</head>\n<body>\n${body}\n</body>\n</html>\n`;

/** In processor time: on a busy machine the clock goes on while other programs have their turn. */
const timeOf = (file: string) => {
  const start = process.cpuUsage();
  webPageFileToText(file);
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
};
const bestTimeOf = (file: string) => Math.min(timeOf(file), timeOf(file), timeOf(file));

/**
 * Eight times the page may take about eight times as long. Code that starts again at each tag takes 64 times.
 * Each try times both pages, as the processor can change its speed between them.
 */
function expectToGrowWith(pageOf: (times: number) => string) {
  const [page, longer] = [pageOf(2_500), pageOf(20_000)];
  let [limit, time] = [0, 1];
  for (let tries = 0; time > limit && tries < 4; tries++)
    [limit, time] = [16 * bestTimeOf(page) + 20, timeOf(longer)];
  expect(time).toBeLessThanOrEqual(limit);
}

describe("webPageFileToText", () => {
  it("takes the text and the readings out of a page", () => {
    const html = page(
      "<h1>山の駅</h1>\n<p>　朝の六時に、<ruby>駅<rp>(</rp><rt>えき</rt><rp>)</rp></ruby>の戸が開く。&amp;</p><p>二</p><script>x < 1</script>",
    );
    const text = "山の駅\n\n　朝の六時に、｜駅《えき》の戸が開く。&\n\n二";
    expect(webPageFileToText(html)).toBe(text);
    for (const start of [
      "\ufeff",
      "\n ",
      '<?xml version="1.0" encoding="Shift_JIS"?>\n',
      "<!-- saved -->",
    ])
      expect(webPageFileToText(start + html)).toBe(text);
    expect(webPageFileToText(html.replace("<!DOCTYPE html>\n", ""))).toBe(text);
  });

  it("takes only the book out of a page of Aozora's, with its unusual characters", () => {
    const html = page(
      `<h1 class="title">山の駅</h1><div class="main_text">朝、<img src="1.png" alt="※(「口＋它」、第3水準1-14-88)" class="gaiji" />と笑う。<br />戸が開く。</div>
       <div class="bibliographical_information">底本：「試験集」</div><div id="card">図書カード</div>`,
    );
    expect(webPageFileToText(html)).toBe(
      "朝、※［＃「口＋它」、第3水準1-14-88］と笑う。\n戸が開く。",
    );
  });

  it.each([
    [
      "<pre>山の駅\n太郎\n\n　朝の六時に\n戸が開く。</pre>",
      "山の駅\n太郎\n\n　朝の六時に\n戸が開く。",
    ],
    ["<p>It&rsquo;s caf&eacute; &mdash; &Uuml;ber&hellip;</p>", "It’s café — Über…"],
    ["<p title='a > b' class=\"c > d\">一</p>", "一"],
    ['<p title="a>一</p><p>二</p>', "一\n\n二"],
    ["<ruby>駅<rt>えき</ruby>と<ruby>雨<rp>(<rt>あめ<rp>)</ruby>", "｜駅《えき》と｜雨《あめ》"],
    ["<ruby>駅と", "駅と"],
    [
      "<p><ruby>駅<rt>えき</rt>の戸</p><p>山に<ruby>雨<rt>あめ</rt></ruby>が</p>",
      "｜駅《えき》の戸\n\n山に｜雨《あめ》が",
    ],
    ["<p><ruby>駅<rt>えき</rt>の戸<br>が開く。</p>", "｜駅《えき》の戸\nが開く。"],
    ["<ruby><p>駅</p><rt>えき</rt></ruby>の戸", "｜駅《えき》の戸"],
    ["<ruby>東<rt>とう</rt>京<rt>きょう</rt></ruby>の駅", "｜東《とう》｜京《きょう》の駅"],
    ["<ruby>駅<rp>(</rp><rt>えき</rt><rp>)</rp></ruby>の戸", "｜駅《えき》の戸"],
    ["<p>朝、<ruby>駅<rt>えき<br>の戸<br>が開く。</p>", "朝、｜駅《えき》\nの戸\nが開く。"],
    ["<ruby>駅<rp><b>（</b></rp><rt>えき</rt><rp><b>）</b></rp></ruby>の戸", "｜駅《えき》の戸"],
    ["<ruby>駅<rp>(<rt>えき<rp>)</rp></ruby>の戸", "｜駅《えき》の戸"],
    ["<ruby>駅<rt>えき<rp>)の戸が開く。", "｜駅《えき》)の戸が開く。"],
    ["<ruby>\n東\n京\n<rt>とうきょう</rt></ruby>の駅", "｜東京《とうきょう》の駅"],
    [
      '<ruby><rb><img class="gaiji" alt="※(「虫＋車」、第3水準1-91-55)"></rb><rp>（</rp><rt>おけら</rt><rp>）</rp></ruby>が鳴く',
      "｜※［＃「虫＋車」、第3水準1-91-55］《おけら》が鳴く",
    ],
    [
      "<ruby><rb>東</rb><rb>京</rb><rt>とう</rt><rt>きょう</rt></ruby>の駅",
      "｜東京《とうきょう》の駅",
    ],
    [
      "<ruby>東京<rp>(</rp><rt>とう</rt><rp>)</rp> <rp>(</rp><rt>きょう</rt><rp>)</rp></ruby>の駅",
      "｜東京《とうきょう》の駅",
    ],
    ["<ruby>駅<rt></rt><rt>えき</rt></ruby>の戸", "｜駅《えき》の戸"],
    [
      "<pre>朝、<ruby>駅<rt>えき\nの戸が\n開く。</pre><p>次</p>",
      "朝、｜駅《えき》\nの戸が\n開く。\n\n次",
    ],
    ["<pre><ruby>駅\n前<rt>えきまえ</rt></ruby></pre>", "駅\n前えきまえ"],
    ["<ruby>駅<rp>&#40;</rp><rt>えき</rt><rp>&#x29;</rp></ruby>の戸", "｜駅《えき》の戸"],
    ["<ruby>駅<rp>&lpar;</rp><rt>えき</rt><rp>&nbsp;｝</rp></ruby>の戸", "｜駅《えき》の戸"],
    ["<ruby><rt>えき</rt></ruby>の戸", "えきの戸"],
    ["<ruby>山<br></rt>駅<rt>えき</rt></ruby>の戸", "山\n駅えきの戸"],
    ["<ruby>朝<br>駅<rt>えき</rt></ruby>の戸", "朝\n駅えきの戸"],
    ["<ruby>駅<rp>の戸が開く。</rp><rt>えき</rt></ruby>", "｜駅の戸が開く。《えき》"],
    ["<ruby>駅<rt>えき</p><p>戸が開く。", "｜駅《えき》\n\n戸が開く。"],
    ["<ruby>駅<rtc>station</rtc></ruby>の戸", "駅stationの戸"],
    [
      `<img src="data:image/png;base64,${"A".repeat(5000)}" class="gaiji" alt="※(「口＋它」、第3水準1-14-88)">`,
      "※［＃「口＋它」、第3水準1-14-88］",
    ],
    ["<ruby>駅<rt>えき</rt>と<ruby>雨<rt>あめ</rt></ruby>", "｜駅《えき》と｜雨《あめ》"],
    ["1 < 2 と <3", "1 < 2 と <3"],
    ["一<!-- x > --><!-- y -->二<!-- z", "一二"],
    ["<textarea>一</textarea><?php echo 1 ?>二", "一二"],
  ])("reads %j as a browser does", (body, text) => {
    expect(webPageFileToText(page(body))).toBe(text);
  });

  it("does not take the title into the text, wherever it is", () => {
    expect(webPageFileToText("<html><title>駅</title><p>一</p></html>")).toBe("一");
    expect(webPageFileToText("<html><head><title>駅</title><body><p>一</p></html>")).toBe("一");
  });

  it.each([
    "<!-- ",
    "<div ",
    "<p ",
    "<",
    "<script> ",
    "<ruby>",
    "<ruby>駅<rtc>え</rtc></ruby>",
    "<rt>",
    "<rp>",
    "<br><rt>",
    "&",
    '<a b="',
    '<a =">" ',
    "<img ",
    "</",
    " \n",
  ])("takes no longer for its size with more of %j", (piece) => {
    expectToGrowWith((times) => `<html><body>${piece.repeat(times)}一</body></html>`);
    expectToGrowWith((times) => piece.repeat(times));
    expectToGrowWith((times) => `<html><body>${piece.repeat(times)}></ruby></body></html>`);
  });

  it("does not look at very many values again for each tag", () => {
    const [plain, unended] = ['<a b="c">', '<a =">" '].map((tag) =>
      bestTimeOf(page(tag.repeat(20_000))),
    );
    expect(unended).toBeLessThan(30 * plain + 20);
  });

  it("takes no longer for its size in a longer book of Aozora's, or a longer word", () => {
    expectToGrowWith((times) => `<html><div class="main_text">${"</div> ".repeat(times)}</html>`);
    expectToGrowWith((times) => `<html><body><ruby>${"駅の戸".repeat(times)}</ruby></body></html>`);
  });

  it.each([
    ["an end that is missing", "<ruby>駅<rt>えき</rt>", ""],
    ["its end at the end of the page", "<ruby>駅<rt>えき</rt>", "</ruby>"],
    ["a bracket and no end", "<ruby>駅<rt>えき<rp>)</rp>", ""],
    ["another word and no end", "<ruby>駅<rt>えき<rb>の", ""],
    ["no end at all", "<ruby>駅<rt>えき", ""],
    ["only another kind of reading", "<ruby>駅<rtc>えき</rtc>", "</ruby>"],
  ])(
    "takes no longer for its size with more text behind a reading with %s",
    (_what, before, after) => {
      const pageOf = (lines: number) =>
        `<html><body>${before}${"の戸が開く。<br>\n".repeat(lines)}${after}</body></html>`;
      expect(webPageFileToText(pageOf(5_000)).split("\n")).toHaveLength(5_000);
      expectToGrowWith(pageOf);
    },
  );

  it("reads a text that begins with very much room", () => {
    expect(webPageFileToText("\n".repeat(20_000_000)).length).toBe(20_000_000);
  });

  it.each([
    "<html>というタグは、<body>の外に書く。",
    "　朝の六時に、駅の戸が開く。",
    "<html>というタグについて書く。".replace("<html>", "「<html>」"),
    "<p>一</p>",
    "<!-- 一 -->".repeat(2000),
    "\n".repeat(100_000) + "一",
    "",
  ])("leaves any other text as it is: %j", (text) => {
    expect(webPageFileToText(text)).toBe(text);
  });
});
