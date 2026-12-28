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

let server: Server;
let site: ReadableStreamDefaultController<Uint8Array> | undefined;
let gaveUp: AbortSignal;
const heard = vi.fn();
const send = (text: string) => site!.enqueue(new TextEncoder().encode(text));

beforeEach(async () => {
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
    return new Response(body, { headers: { "content-type": "text/html" } });
  });
});
afterEach(() => {
  vi.useRealTimers();
  server.closeAllConnections();
  server.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The proxy first waits a little for all of an answer. */
const hearsFirst = () =>
  vi.waitFor(() => expect(heard).toHaveBeenLastCalledWith(6), { timeout: 10_000 });

const start = () => download("https://ncode.syosetu.com/n1/1/", "Failed");

it("hears of each part as the site sends it", async () => {
  const whole = start();
  await vi.waitFor(() => expect(site).toBeDefined());
  send("一。");
  await hearsFirst();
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
  await hearsFirst();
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

it("lets go of the site when it gives up on it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const outcome = expect(start()).rejects.toThrow("The site stopped answering.");
  await vi.waitFor(() => expect(site).toBeDefined());
  send("一。");
  await hearsFirst();
  expect(gaveUp.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(SILENCE_MS);
  await outcome;
  await vi.waitFor(() => expect(gaveUp.aborted).toBe(true));
});
