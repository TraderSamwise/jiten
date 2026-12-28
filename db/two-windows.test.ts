import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Origin, bundleApp, type BrowserWindow } from "@/test/browser-windows";

let origin: Origin;
beforeEach(async () => {
  await bundleApp();
  vi.useFakeTimers();
  origin = new Origin();
});
afterEach(() => {
  origin.dispose();
  vi.useRealTimers();
});
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function edits(windows: BrowserWindow[], n: number, gap: number) {
  const out = { saved: 0, error: 0, noDb: 0 };
  for (let i = 0; i < n; i++) {
    const db = windows[i % windows.length].userDb;
    if (!db) out.noDb++;
    else
      db.runAsync("INSERT INTO app_flags (key, value) VALUES (?, '1')", [`edit-${i}`]).then(
        () => out.saved++,
        () => out.error++,
      );
    await wait(gap);
  }
  return out;
}

it("measure: two visible", async () => {
  const a = await origin.open("A");
  await wait(3000);
  console.log("A alone", a.text, !!a.userDb);
  const b = await origin.open("B");
  await wait(3000);
  origin.moves = 0;
  const out = await edits([a, b], 12, 4990);
  console.log("two visible 60s: moves", origin.moves, out, a.reloads, b.reloads, a.text, "|", b.text);
  expect(a).toBeTruthy();
});
it("measure: switching", async () => {
  const a = await origin.open("A");
  await wait(3000);
  a.hide();
  const b = await origin.open("B");
  await wait(3000);
  console.log("switch", a.text, !!a.userDb, "|", b.text, !!b.userDb);
  origin.moves = 0;
  await wait(60000);
  console.log("moves idle", origin.moves);
  b.hide();
  a.show();
  await wait(3000);
  console.log("back", a.text, !!a.userDb, "|", b.text, !!b.userDb, origin.moves);
});
it("measure: both at once", async () => {
  const a = await origin.open("A");
  const b = await origin.open("B");
  await wait(5000);
  origin.moves = 0;
  await wait(60000);
  console.log("both at once moves", origin.moves, a.text, "|", b.text);
});
it("measure: hidden boot, crash", async () => {
  const a = await origin.open("A");
  await wait(3000);
  const b = await origin.open("B", { visible: false });
  await wait(5000);
  origin.moves = 0;
  await wait(60000);
  console.log("background tab: moves", origin.moves, a.text, !!a.userDb, "|", b.text);
  b.show();
  a.hide();
  await wait(3000);
  b.crash();
  a.show();
  await wait(3000);
  console.log("after crash", a.text, !!a.userDb);
});
it("measure: dense edits", async () => {
  const a = await origin.open("A");
  await wait(3000);
  const b = await origin.open("B");
  await wait(3000);
  origin.moves = 0;
  const out = await edits([a, b], 1200, 49);
  await wait(3000);
  console.log("dense", origin.moves, out, "reloads", a.reloads, b.reloads, a.text.slice(0, 200), "|", b.text.slice(0, 200));
});
it("measure: work in progress at a tab switch", async () => {
  const a = await origin.open("A");
  await wait(3000);
  const db = a.userDb!;
  let done = 0;
  let failed = "";
  void (async () => {
    try {
      await db.runAsync("BEGIN");
      for (let i = 0; i < 400; i++) {
        await db.runAsync("INSERT INTO app_flags (key, value) VALUES (?, '1')", [`row-${i}`]);
        done++;
      }
      await db.runAsync("COMMIT");
    } catch (e) {
      failed = String(e);
    }
  })();
  await wait(100);
  a.hide();
  const b = await origin.open("B");
  await wait(8000);
  const kept = origin.userFile.prepare("SELECT count(*) n FROM app_flags WHERE key LIKE 'row-%'").get();
  console.log("batch", { done, failed, kept, reloads: a.reloads }, b.text, !!b.userDb);
});
