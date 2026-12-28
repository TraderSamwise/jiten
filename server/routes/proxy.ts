import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { AppVariables } from "../types";

// Reverse-proxy for external sites that reject cross-origin/host-mismatched
// requests, at /proxy/:route/*. In prod a vercel.json rewrite brings these paths
// here as they are; the local dev server mounts the same app.
const ORIGINS: Record<string, string> = {
  aozora: "https://www.aozora.gr.jp",
  "syosetu-api": "https://api.syosetu.com",
  syosetu: "https://ncode.syosetu.com",
};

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
      signal: c.req.raw.signal,
    });

    const ct = upstream.headers.get("content-type");
    // Passed on as it comes in: the app gives up on a download that falls silent.
    if (ct) c.header("content-type", ct);
    // Without this the adapter reads ahead, and passes off what came in before the
    // connection broke as the whole answer.
    if (upstream.body) c.header("transfer-encoding", "chunked");
    return c.body(upstream.body as ReadableStream, upstream.status as ContentfulStatusCode);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Proxy error for ${targetUrl}:`, msg);
    return c.json({ error: `Proxy error: ${msg}` }, 502);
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
  .get("/proxy/*", handleProxy);
