import { describe, expect, it } from "vitest";
import { webPageFileToText } from "./web-page-file";

const page = (body: string, head = "<title>駅</title><style>p { color: red }</style>") =>
  `<!DOCTYPE html>\n<html lang="ja">\n<head>${head}</head>\n<body>\n${body}\n</body>\n</html>\n`;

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
