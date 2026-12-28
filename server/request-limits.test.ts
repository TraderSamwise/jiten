/** The size of a request, over a real local connection. Nothing behind the server is called. */
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { getRequestListener } from "@hono/node-server";
import { Webhook } from "svix";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));
vi.mock("@clerk/backend", () => ({ verifyToken: async () => ({ sub: "user" }) }));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { app } from "./app";

/** Reads no body. */
const WITHOUT_BODY = ["/api/turso-token"];
const ROUTES = [
  ...new Set(app.routes.filter(({ method }) => method === "POST").map(({ path }) => path)),
].filter((path) => !WITHOUT_BODY.includes(path));

const SECRET = `whsec_${Buffer.from("a secret for this test").toString("base64")}`;
let server: Server;
beforeAll(async () => {
  server = createServer(getRequestListener(app.fetch, { overrideGlobalObjects: false }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("CLERK_SECRET_KEY", "key");
  vi.stubEnv("CLERK_WEBHOOK_SECRET", SECRET);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Nothing is called here")));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Sends the parts as they are, and says how long they are only if told to. */
function post(path: string, parts: (string | Buffer)[], headers: Record<string, string> = {}) {
  return new Promise<{ status?: number; body: unknown }>((resolve, reject) => {
    const { port } = server.address() as AddressInfo;
    const sent = request(
      {
        port,
        path,
        method: "POST",
        headers: {
          Authorization: "Bearer token",
          "Content-Type": "application/json",
          "svix-id": "msg",
          "svix-timestamp": "1",
          "svix-signature": "v1,none",
          ...headers,
        },
      },
      (response) => {
        let text = "";
        response.on("data", (part) => (text += part));
        response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
      },
    );
    sent.on("error", reject);
    for (const part of parts) sent.write(part);
    sent.end();
  });
}

const TOO_LARGE = { status: 413, body: { error: "Request body is too large" } };
const megabyte = Buffer.alloc(1024 * 1024, "x");
const large = ['{"word":"', megabyte, megabyte, megabyte, '"}'];

test("knows the routes that read a body", () => {
  expect(ROUTES).toHaveLength(6);
});

test.each(ROUTES)("%s refuses a large body", async (path) => {
  expect(await post(path, large)).toEqual(TOO_LARGE);
  const length = large.reduce((sum, part) => sum + part.length, 0);
  expect(await post(path, large, { "Content-Length": String(length) })).toEqual(TOO_LARGE);
});

test.each(ROUTES)("%s reads a small body that comes in parts", async (path) => {
  const { status } = await post(path, ["{", '"a"', ":1}"]);
  // What it holds is wrong, or its signature.
  expect(status).toBe(path === "/api/provision-db" ? 401 : 400);
});

test("a signed message of the sign-in service arrives as it was signed", async () => {
  const message = JSON.stringify({ type: "user.updated", data: { first_name: "猫" } });
  const now = new Date();
  const headers = {
    "svix-id": "msg_1",
    "svix-timestamp": String(Math.floor(now.getTime() / 1000)),
    "svix-signature": new Webhook(SECRET).sign("msg_1", now, message),
  };
  expect(await post("/api/provision-db", [message], headers)).toEqual({
    status: 200,
    body: { ok: true, ignored: true },
  });
});
