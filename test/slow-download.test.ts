// @vitest-environment jsdom

/**
 * A download as the web app makes it: jsdom's XMLHttpRequest, over a real
 * connection, through the server's proxy. Only the site behind that is made up.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => ((globalThis as any).__DEV__ = true));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { download, SILENCE_MS } from "@/lib/download";
import { app } from "@/server/app";
import { allowNovels } from "@/server/routes/proxy";

let server: Server;
let site: ReadableStreamDefaultController<Uint8Array> | undefined;
let gaveUp: AbortSignal;
const heard = vi.fn();
const send = (text: string) => site!.enqueue(new TextEncoder().encode(text));

beforeEach(async () => {
  // As `yarn serve:dev` does, whose proxy a page of a novel goes through.
  allowNovels();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  heard.mockClear();
  site = undefined;
  server = createServer(getRequestListener(app.fetch, { overrideGlobalObjects: false }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const Xhr = window.XMLHttpRequest;
  vi.stubGlobal(
    "XMLHttpRequest",
    class extends Xhr {
      constructor() {
        super();
        this.addEventListener("progress", (event) => heard(event.loaded));
      }
      open(method: string, url: string) {
        super.open(method, url.replace("http://localhost:3001", address));
      }
    },
  );
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    gaveUp = init.signal!;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => void (site = controller),
    });
    const headers = { "content-type": "text/html", "transfer-encoding": "chunked" };
    return new Response(body, { headers });
  });
});
afterEach(() => {
  vi.useRealTimers();
  server.closeAllConnections();
  server.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const NOVEL = "https://ncode.syosetu.com/n1/1/";
/** Kept by Vercel if it is whole, so the proxy waits a little for all of it. */
const BOOK = "https://www.aozora.gr.jp/cards/1/files/1_2.html";
const start = (address = NOVEL) => download(address, "Failed");

it("hears of each part as the site sends it", async () => {
  const whole = start();
  await vi.waitFor(() => expect(site).toBeDefined());
  send("一。");
  await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith(6));
  send("二。");
  await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith(12));
  site!.close();
  expect(new TextDecoder().decode(await whole)).toBe("一。二。");
});

it("does not take part of a page for all of it", async () => {
  const whole = start();
  const outcome = expect(whole).rejects.toThrow("The connection to the site was lost.");
  await vi.waitFor(() => expect(site).toBeDefined());
  send("一。");
  await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith(6));
  site!.error(new Error("terminated"));
  await outcome;
});

it("does not take a page that broke off at once for all of it", async () => {
  vi.stubGlobal("fetch", async () => {
    let read = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (read++) controller.error(new Error("terminated"));
        else controller.enqueue(new TextEncoder().encode("一。"));
      },
    });
    return new Response(body);
  });
  await expect(start()).rejects.toThrow("The connection to the site was lost.");
});

it.each([NOVEL, BOOK])("does not take the first 128 KB of %s for all of it", async (address) => {
  for (let i = 0; i < 5; i++) {
    site = undefined;
    const outcome = expect(start(address)).rejects.toThrow("The connection to the site was lost.");
    await vi.waitFor(() => expect(site).toBeDefined());
    for (let part = 0; part < 8; part++) send("x".repeat(16 * 1024));
    // Once those are read, as what is unread is lost with the connection.
    await new Promise((resolve) => setTimeout(resolve, 5));
    site!.error(new Error("terminated"));
    await outcome;
  }
});

it("does not take the first 20 MB of a page for all of it", async () => {
  const outcome = expect(start(BOOK)).rejects.toThrow("The connection to the site was lost.");
  await vi.waitFor(() => expect(site).toBeDefined());
  for (let part = 0; part < 21; part++) send("x".repeat(1024 * 1024));
  await outcome;
});

it("lets go of the site when it gives up on it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const outcome = expect(start()).rejects.toThrow("The site stopped answering.");
  await vi.waitFor(() => expect(site).toBeDefined());
  send("一。");
  await vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith(6));
  expect(gaveUp.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(SILENCE_MS);
  await outcome;
  await vi.waitFor(() => expect(gaveUp.aborted).toBe(true));
});
