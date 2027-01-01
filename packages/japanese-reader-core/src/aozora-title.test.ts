import { describe, expect, it } from "vitest";
import { aozoraTitle } from "./aozora-title";

const RULE = "-".repeat(55);
const LEGEND = `${RULE}\n【テキスト中に現れる記号について】\n\n《》：ルビ\n（例）駅《えき》\n${RULE}\n`;
const END =
  "底本：「試験集」試験社\n\n青空文庫作成ファイル：\nこのファイルは、青空文庫で作られました。\n";
const withLegend = (...lines: string[]) =>
  `${lines.join("\n")}\n\n${LEGEND}\n　駅《えき》の戸が開く。\n`;

describe("aozoraTitle", () => {
  it.each([
    [["山の駅", "試験太郎"], "山の駅", "試験太郎"],
    [["山の駅", "――ある朝――", "試験太郎"], "山の駅 ――ある朝――", "試験太郎"],
    [["山の駅", "試験太郎", "見本花子訳"], "山の駅", "試験太郎"],
    [
      ["山の駅", "THE STATION", "ジョン・スミス　John Smith", "見本花子訳"],
      "山の駅",
      "ジョン・スミス",
    ],
    [["Station Tales", "試験太郎"], "Station Tales", "試験太郎"],
    [["山の駅", "見本花子訳", "試験太郎"], "山の駅", "試験太郎"],
    [["山の駅", "見本花子譯", "試験太郎"], "山の駅", "試験太郎"],
    [["山の駅", "前編", "試験太郎"], "山の駅 前編", "試験太郎"],
    [["山の駅", "第二編", "試験太郎"], "山の駅 第二編", "試験太郎"],
    [["山の駅", "現代語訳", "試験太郎", "見本花子編"], "山の駅 現代語訳", "試験太郎"],
    [["山の駅", "試験太郎", "見本花子現代語訳"], "山の駅", "試験太郎"],
    [["山の駅", "完結編", "試験太郎"], "山の駅 完結編", "試験太郎"],
    [["山の駅", "ある朝の話", "試験千絵"], "山の駅 ある朝の話", "試験千絵"],
    [["山の駅", "試験太郎", "見本花子訳注"], "山の駅", "試験太郎"],
    [["駅《えき》と※［＃「口＋它」、第3水準1-14-88］", "試験太郎"], "駅と咜", "試験太郎"],
  ])("reads the lines before the legend: %j", (lines, title, author) => {
    expect(aozoraTitle(withLegend(...lines))).toEqual({ title, author });
    expect(aozoraTitle(withLegend(...lines).replace(/\n/g, "\r\n"))).toEqual({ title, author });
  });

  it("reads the first lines of a text without notation, which has no legend", () => {
    const text = `山の駅\n試験太郎\n\n　戸が開く。\n\n${END}`;
    expect(aozoraTitle(text)).toEqual({ title: "山の駅", author: "試験太郎" });
  });

  it.each([
    ["has no such form", "山の駅\n試験太郎\n\n　戸が開く。\n"],
    ["has lines of dashes between its scenes", `山の駅\n太郎\n${RULE}\n朝\n${RULE}\n夜\n`],
    ["names no author", withLegend("山の駅")],
    ["has a part and no author", withLegend("山の駅", "前編")],
    ["names only who translated it", withLegend("山の駅", "見本花子訳")],
    ["has a subtitle and no author", withLegend("山の駅", "――ある朝――")],
    ["has other lines of dashes", withLegend("山の駅", "試験太郎").replaceAll(RULE, `${RULE}-`)],
    ["begins with its story", `一\n　駅の戸が開く。まだ暗い。\n\n${END}`],
    ["begins with what is said", `「早いね、」\n「もう六時です。」\n\n${END}`],
    ["names nothing", withLegend("")],
    ["has only a note for a title", withLegend("［＃大見出し］", "試験太郎")],
    ["has more than names before the legend", withLegend(..."一二三四五六七")],
    ["has a paragraph before the legend", withLegend("山の駅", "戸が開く。".repeat(30))],
    ["only says that it is from Aozora", `戸が開く。\n青空文庫作成ファイル：\n`],
  ])("is null for a text that %s", (_what, text) => {
    expect(aozoraTitle(text)).toBeNull();
  });

  it("is quick also with a very long run of spaces", () => {
    const start = performance.now();
    aozoraTitle(withLegend(`山の駅${" ".repeat(100_000)}x`, "試験太郎"));
    expect(performance.now() - start).toBeLessThan(200);
  });
});
