/**
 * Opens the pages of the app at the sizes of an iPad and of a split screen, and fails if the texts
 * and fields of one are together wider than its column, or one sticks out of its box, or if a
 * button cannot be reached in a low window. The tests cannot see that, as jsdom lays nothing out.
 * Nothing is asked of a live service.
 *
 *   EXPO_NO_DOTENV=1 EXPO_PUBLIC_DICT_MANIFEST_URL=http://localhost:8790/dict/dict-manifest.json \
 *     yarn expo export -p web --no-minify --output-dir /tmp/site
 *   node scripts/walk-sizes.mjs /tmp/site DICT [--ipad] [--pictures DIR]
 *
 * DICT is a folder with the published dictionary files and their `dict-manifest.json`. `--ipad`
 * takes away the limit of 960 that only the website has; its tabs stay at the top.
 * Playwright is no dependency of the app: `npm i playwright-core` and `npx playwright-core install
 * webkit` in any folder, and give that folder as PLAYWRIGHT.
 */
import assert from "node:assert/strict";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { ipad: { type: "boolean" }, pictures: { type: "string" } },
});
const [site, dict] = positionals.map((folder) => path.resolve(folder));
assert(site && dict, "node scripts/walk-sizes.mjs SITE DICT [--ipad] [--pictures DIR]");
const { webkit } = createRequire(path.resolve(process.env.PLAYWRIGHT ?? ".", "x.js"))(
  "playwright-core",
);

const PORT = 8790;
const SIZES = [
  [820, 1180],
  [1180, 820],
  [1366, 1024],
  [744, 1133],
  [678, 1180],
  [507, 1180],
  [320, 1180],
];
const TABLET_WIDTH = 744;
const LIST = "default-jlpt-n5-words";

const button = (name) => (page) => page.getByRole("button", { name, exact: true }).first().click();
const type = (placeholder, text) => async (page) => {
  await page.getByPlaceholder(placeholder).fill(text);
  await page.waitForTimeout(1500);
};
/** The name of a page, its address, the most its column may be wide, and what is done there. */
const PAGES = [
  ["search", "/dictionary", 800, type(/^Search /, "eat")],
  ["word", "/dictionary/word/1326980", 800],
  ["kanji", "/dictionary/kanji/食", 800],
  ["lists", "/lists", 800, button("New List")],
  ["list", `/lists/${LIST}`, 800],
  ["library", "/reader", 800],
  ["reader settings", "/reader", 700, openReaderSettings],
  ["word in a book", "/reader", 800, openWordInBook],
  ["statistics", `/lists/stats?listId=${LIST}`, 700],
  ["marked", `/lists/marked-for-review?listId=${LIST}`, 800],
  ["settings", "/settings", 700],
  ["typing game", `/lists/typing-game?listId=${LIST}`, 500],
  ["connect game", `/lists/connect-game?listId=${LIST}`, 500],
  ["games", `/lists/${LIST}`, 500, button("Games"), "[role=dialog]"],
  ["bookmark", "/dictionary/word/1326980", 256, openNewList, "[role=dialog]"],
];

/** Pages that need some height, and what has to be in reach there in a window of 600 by 480. */
const LOW_PAGES = [
  ["study", `/lists/study?listId=${LIST}`, ["Close", "Study menu", "Fail", "Pass"]],
  ["typing game", `/lists/typing-game?listId=${LIST}`, ["Close", "Start"]],
  ["connect game", `/lists/connect-game?listId=${LIST}`, ["Close", "Timed", "Start"]],
];

const firstLine = (page) => page.frameLocator("iframe").getByText("こんな夢を見た").first();

async function openBook(page) {
  await page
    .getByRole("button", { name: /^夢十夜/ })
    .first()
    .click();
  await firstLine(page).waitFor();
}

async function openReaderSettings(page) {
  await openBook(page);
  await button("Reader settings")(page);
}

async function openWordInBook(page) {
  await openBook(page);
  // Its second character. The first is a space.
  await firstLine(page).click({ position: { x: 20, y: 35 } });
  await page.getByRole("button", { name: "Bookmark", exact: true }).waitFor();
}

async function openNewList(page) {
  await button("Bookmark")(page);
  await page.getByText("New List...").click();
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
TYPES[".wasm"] = "application/wasm";
TYPES[".json"] = "application/json";

/** The website's own limit is in two places of the bundle, which has its names if not minified. */
function withoutLimit(script) {
  const limits = [/WEB_MAX_WIDTH = 960/, /maxWidth: 960,(?=\s*width: "100%")/];
  for (const limit of limits) assert(limit.test(script), `${limit} is not in the bundle`);
  return script.replace(limits[0], "WEB_MAX_WIDTH = Infinity").replace(limits[1], "");
}

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const name = decodeURIComponent(pathname);
  let file = name.startsWith("/dict/")
    ? path.join(dict, path.basename(name))
    : path.join(site, name);
  if (!existsSync(file) || !statSync(file).isFile()) {
    if (/^\/(dict|api|proxy)\//.test(name)) return void res.writeHead(404).end();
    file = path.join(site, "index.html");
  }
  const headers = { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" };
  if (values.ipad && /\/entry-[^/]*\.js$/.test(name))
    return void res.writeHead(200, headers).end(withoutLimit(readFileSync(file, "utf8")));
  const { size } = statSync(file);
  const [, from, to] = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "") ?? [];
  const [start, end] = [Number(from ?? 0), to ? Number(to) : size - 1];
  const part = from && { "content-range": `bytes ${start}-${end}/${size}` };
  res.writeHead(part ? 206 : 200, { ...headers, ...part, "content-length": end - start + 1 });
  createReadStream(file, { start, end }).pipe(res);
}).listen(PORT);

/** How wide the texts and fields in view are together, and which are not in their box. */
function measure(within) {
  const root = [...document.querySelectorAll(within)].at(-1);
  const header = within === "body" ? 130 : 0;
  let [left, right, outside] = [Infinity, 0, new Set()];
  for (const el of root.querySelectorAll("*")) {
    const own = [...el.childNodes].some((node) => node.nodeType === 3 && node.data.trim());
    const box = el.getBoundingClientRect();
    if (!(own || el.tagName === "INPUT") || !box.width) continue;
    if (box.top > innerHeight || box.bottom < header) continue;
    left = Math.min(left, box.left);
    right = Math.max(right, box.right);
    let frame = el.parentElement;
    while (frame && getComputedStyle(frame).borderRightWidth === "0px") frame = frame.parentElement;
    const edges = frame?.getBoundingClientRect() ?? { left: 0, right: innerWidth };
    const [first, last] = [Math.max(0, edges.left), Math.min(innerWidth, edges.right)];
    if (box.right > last + 1 || box.left < first - 1) outside.add(el.textContent.slice(0, 30));
  }
  return { width: Math.round(right - left), outside: [...outside] };
}

const profile = mkdtempSync(path.join(tmpdir(), "walk-sizes-"));
const context = await webkit.launchPersistentContext(profile, { hasTouch: true });
await context.route(
  (url) => url.hostname !== "localhost" && /^http/.test(url.protocol),
  (route) => route.abort(),
);
const page = context.pages()[0];
page.setDefaultTimeout(10_000);
const open = (address) => page.goto(`http://localhost:${PORT}${address}`);

await open("/dictionary");
const download = page.getByText(/^Download Dictionary/);
const search = page.getByPlaceholder(/^Search /);
await download.or(search).first().waitFor();
// WebKit can still have it from another run.
if (await download.isVisible()) await download.click();
await search.waitFor({ timeout: 120_000 });
await open(`/lists/${LIST}`);
await page.getByText(/^Study/).waitFor({ timeout: 120_000 });

/**
 * Whether a button can be brought into the window by the wheel, whole and with nothing over it.
 * Playwright's own click would also move what neither a wheel nor a finger can.
 */
async function isInReach(label) {
  const button = page.getByRole("button", { name: label, exact: true }).first();
  await page.mouse.move(300, 240);
  await page.mouse.wheel(0, -5000);
  for (let turn = 0; turn < 10; turn++) {
    await page.waitForTimeout(150);
    const isSeen = await button.evaluate((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      const isInside = left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
      // Within its round corners.
      const points = [left + 6, right - 6].flatMap((x) => [top + 6, bottom - 6].map((y) => [x, y]));
      points.push([(left + right) / 2, (top + bottom) / 2]);
      return isInside && points.every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
    });
    if (isSeen) return true;
    await page.mouse.wheel(0, 80);
  }
  return false;
}

const faults = [];
for (const [name, address, most, act, within = "body"] of PAGES) {
  await page.setViewportSize({ width: 820, height: 1180 });
  await open(address);
  await page.waitForTimeout(2500);
  await act?.(page);
  await page.waitForTimeout(500);
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    const found = await page.evaluate(measure, within);
    const size = `${name} at ${width}x${height}`;
    if (width >= TABLET_WIDTH && found.width > most)
      faults.push(`${size}: ${found.width} wide, not ${most}`);
    if (found.outside.length) faults.push(`${size}: not in its box: ${found.outside}`);
    if (!Number.isFinite(found.width)) faults.push(`${size}: nothing there`);
    if (!values.pictures) continue;
    mkdirSync(values.pictures, { recursive: true });
    await page.screenshot({ path: path.join(values.pictures, `${name}-${width}x${height}.png`) });
  }
}
await page.setViewportSize({ width: 600, height: 480 });
for (const [name, address, names] of LOW_PAGES) {
  await open(address);
  await page.waitForTimeout(3500);
  for (const label of names)
    if (!(await isInReach(label))) faults.push(`${name} at 600x480: ${label} is out of reach`);
  if (values.pictures)
    await page.screenshot({ path: path.join(values.pictures, `${name}-low.png`) });
}
await context.close();
server.close();
const walked = `${PAGES.length} pages at ${SIZES.length} sizes and ${LOW_PAGES.length} low ones`;
console.log(faults.join("\n") || `${walked}: nothing wrong`);
process.exitCode = faults.length ? 1 : 0;
