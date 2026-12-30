import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import { readAhead } from "../lib/read-ahead";
import { limitProxy } from "../middleware/rateLimit";
import type { AppVariables } from "../types";

// Reverse-proxy for external sites that reject cross-origin/host-mismatched
// requests, at /proxy/:route/*. In prod a vercel.json rewrite brings these paths
// here as they are; the local dev server mounts the same app.
const ORIGINS: Record<string, string> = {
  aozora: "https://www.aozora.gr.jp",
  "syosetu-api": "https://api.syosetu.com",
  syosetu: "https://ncode.syosetu.com",
};

/**
 * For how many seconds Vercel may answer from its own copy, rather than ask the site again.
 * Not a Syosetu novel: it can be revised at any time, and the app dates its copy by the download.
 */
const KEPT_FOR: Record<string, number> = { aozora: 86_400, "syosetu-api": 300 };

/** Far above a long novel, which is a few MB, and the list of all books. */
const MAX_BYTES = 20 * 1024 * 1024;
/** Before `maxDuration` in vercel.json, so that the app is told. */
const TIME_LIMIT_MS = 55_000;
/** The app gives up after 30 seconds without a sign, so an answer is not held back for long. */
const READ_AHEAD_MS = 3_000;

/** The name of api/[...route].ts as a parameter, with or without its brackets. */
const VERCEL_ROUTE = /^(?:\[|%5B)?\.\.\.route(?:\]|%5D)?=/i;

async function handleProxy(c: Context) {
  // From the address itself, since Hono decodes a path, and %2F is not the same as /.
  const { pathname, search } = new URL(c.req.url);
  const [, route, path] = pathname.match(/^\/proxy\/([^/]*)\/(.*)$/) ?? [];
  if (!route || !Object.hasOwn(ORIGINS, route)) {
    return c.json({ error: "Unknown proxy route" }, 404);
  }

  // Vercel can add which file of api/ it ran to the query. The rest goes on as it is.
  const asked = search.slice(1).split("&");
  const query = asked.filter((part) => !VERCEL_ROUTE.test(part)).join("&");
  const targetUrl = `${ORIGINS[route]}/${path}${query ? `?${query}` : ""}`;

  const start = Date.now();
  try {
    const upstream = await fetch(targetUrl, {
      // No explicit Host header: undici treats it as a forbidden header and sets
      // it from targetUrl's host anyway, which is already the correct upstream.
      headers: {
        referer: `${ORIGINS[route]}/`,
        "user-agent": c.req.header("user-agent") ?? "Mozilla/5.0 (compatible)",
        accept: c.req.header("accept") ?? "*/*",
      },
      // Nor is there anyone to wait for the site once the app has given up.
      signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(TIME_LIMIT_MS)]),
    });
    if (Number(upstream.headers.get("content-length")) > MAX_BYTES) {
      await upstream.body?.cancel();
      return c.json({ error: "The answer of the site is too large" }, 502);
    }

    const ct = upstream.headers.get("content-type");
    // Passed on as it comes in: the app gives up on a download that falls silent.
    if (ct) c.header("content-type", ct);
    const status = upstream.status as ContentfulStatusCode;
    if (!upstream.body) return c.body(null, status);

    // One that states no length and is not in chunks may have been cut off without a trace.
    const hasEnd = ["content-length", "transfer-encoding"].some((h) => upstream.headers.has(h));
    const mayBeKept = status === 200 && route in KEPT_FOR && hasEnd;
    const time = mayBeKept ? start + READ_AHEAD_MS - Date.now() : 0;
    const { stream, size } = await readAhead(upstream.body, MAX_BYTES, time);
    // Only a whole answer, as nobody could open a book while part of it is kept.
    if (mayBeKept && size) {
      c.header("cache-control", `public, max-age=0, s-maxage=${KEPT_FOR[route]}`);
    }
    // Without this the adapter reads ahead, and passes off what came in before the
    // connection broke as the whole answer.
    c.header("transfer-encoding", "chunked");
    return c.body(stream, status);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Proxy error for ${targetUrl}:`, msg);
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    return c.json({ error: `Proxy error: ${msg}` }, isTimeout ? 504 : 502);
  }
}

/** The app reads what is proxied itself, so every answer is served as data. */
const asData: MiddlewareHandler = async (c, next) => {
  await next();
  c.res.headers.set("content-security-policy", "sandbox");
  c.res.headers.set("x-content-type-options", "nosniff");
};

export const proxyRoute = new Hono<{ Variables: AppVariables }>()
  .use("/proxy/*", asData)
  .get("/proxy/*", limitProxy, handleProxy);
