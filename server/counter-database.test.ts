/** The counters as they reach their database: the real library, over a real local connection. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { countRequest, resetQuotaState } from "@/api/_shared/rate-limit";
import { answerOverHttp } from "@/test/sync-server";

let db: Database.Database;
let server: Server;
let isSilent: boolean;
beforeEach(async () => {
  db = new Database(":memory:");
  isSilent = false;
  server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    if (isSilent) return;
    // The library first asks which version of the protocol there is.
    if (!body) return response.writeHead(404).end();
    response.setHeader("content-type", "application/json");
    response.end(await answerOverHttp(db, body).text());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  vi.stubEnv("TURSO_QUOTA_DB_URL", `http://127.0.0.1:${port}`);
  vi.stubEnv("TURSO_QUOTA_DB_TOKEN", "key");
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  resetQuotaState();
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
  db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const count = async (name: "ai" | "proxy", times: number) => {
  const outcomes = await Promise.all(
    Array.from({ length: times }, () =>
      countRequest(name, "ann").then(
        () => 200,
        (err) => err.status,
      ),
    ),
  );
  return [200, 429, 503].map((status) => outcomes.filter((outcome) => outcome === status).length);
};
const stored = () => db.prepare("SELECT name, count FROM request_counts ORDER BY name").all();

it("counts", async () => {
  expect(await count("ai", 45)).toEqual([40, 5, 0]);
  expect(stored()).toEqual([{ name: "ai", count: 40 }]);
});

it("counts again once the database answers, however many requests it left unanswered", async () => {
  await count("ai", 1);
  isSilent = true;
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms / 50));
  // The library sends no more than 20 at once.
  expect(await count("proxy", 30)).toEqual([30, 0, 0]);
  expect(spy).toHaveBeenCalledWith(5_000);
  isSilent = false;
  expect(await count("ai", 45)).toEqual([39, 6, 0]);
});
