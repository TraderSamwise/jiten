import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import { readAhead } from "../lib/read-ahead";
import { limitProxy } from "../middleware/rateLimit";
import type { AppVariables } from "../types";

// Reverse-proxy for external sites that reject cross-origin/host-mismatched
// requests, at /proxy/:route/*. In prod a vercel.json rewrite brings these paths
// here as they are; the local dev server mounts the same app.
interface Site {
  origin: string;
  /** The addresses there that the app asks for, by their path and what follows it. */
  takes: (path: string, query: string) => boolean;
  /** Only for `yarn serve:dev`. */
  isForDevelopment?: true;
}

/** What `searchNovels()` in lib/syosetu-api.ts sends, each once. */
const SEARCH: Record<string, RegExp> = {
  word: /./s,
  out: /^json$/,
  lim: /^\d\d$/,
  order: /^hyoka$/,
  of: /^[a-z]+(?:-[a-z]+)*$/,
};

const SITES: Record<string, Site> = {
  // The list of all books, and their pages (lib/aozora-api.ts).
  aozora: {
    origin: "https://www.aozora.gr.jp",
    takes: (path, query) =>
      query === "" &&
      (path === "/index_pages/list_person_all_extended_utf8.zip" ||
        /^\/cards\/\d+\/files\/[\w-]+\.html$/.test(path)),
  },
  "syosetu-api": {
    origin: "https://api.syosetu.com",
    takes: (path, query) => {
      const asked = [...new URLSearchParams(query)];
      return (
        path === "/novelapi/api/" &&
        new Set(asked.map(([name]) => name)).size === asked.length &&
        asked.some(([name]) => name === "word") &&
        asked.every(([name, value]) => Object.hasOwn(SEARCH, name) && SEARCH[name].test(value))
      );
    },
  },
  // A novel, a further page of its chapters, and a chapter. Syosetu refuses them to the website's
  // server, so the website does not ask, see `areNovelsRefused`.
  syosetu: {
    origin: "https://ncode.syosetu.com",
    takes: (path, query) =>
      /^\/n\d+[a-z]*\/(?:\d+\/)?$/.test(path) && (query === "" || /^p=\d+$/.test(query)),
    isForDevelopment: true,
  },
};

let isDevelopment = false;

/** For a developer's own computer, which Syosetu answers. */
export function allowNovels(areAllowed = true): void {
  isDevelopment = areAllowed;
}

/** The site, if the app asks it for such an address. */
const siteFor = ({ origin, pathname, search }: URL): Site | undefined =>
  Object.values(SITES).find(
    (site) =>
      site.origin === origin &&
      (isDevelopment || !site.isForDevelopment) &&
      site.takes(pathname, search.slice(1)),
  );

/** A site has one or two, such as to the address with a slash at its end. */
const MAX_REDIRECTS = 3;

/** Follows a redirect only to where the app could have asked itself. Null if it leads elsewhere. */
async function fetchFrom(site: Site, url: URL, init: RequestInit): Promise<Response | null> {
  for (let redirects = 0; ; redirects++) {
    const headers = { ...init.headers, referer: `${site.origin}/` };
    const response = await fetch(url.href, { ...init, headers, redirect: "manual" });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status > 399 || !location) return response;
    await response.body?.cancel();
    const next = URL.canParse(location, url) ? new URL(location, url) : null;
    const nextSite = next && siteFor(next);
    if (!nextSite || redirects === MAX_REDIRECTS) return null;
    [site, url] = [nextSite, next];
  }
}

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
  if (!route || !Object.hasOwn(SITES, route)) {
    return c.json({ error: "Unknown proxy route" }, 404);
  }

  // Vercel can add which file of api/ it ran to the query. The rest goes on as it is.
  const asked = search.slice(1).split("&");
  const query = asked.filter((part) => !VERCEL_ROUTE.test(part)).join("&");
  const target = new URL(`${SITES[route].origin}/${path}${query ? `?${query}` : ""}`);
  const site = siteFor(target);
  if (site !== SITES[route]) {
    // Syosetu's own answer, by which the app knows what to say.
    const isRefused = SITES[route].isForDevelopment && !isDevelopment;
    return c.json({ error: "Not an address that the app uses" }, isRefused ? 403 : 404);
  }

  const start = Date.now();
  try {
    const upstream = await fetchFrom(site, target, {
      // No explicit Host header: undici treats it as a forbidden header and sets
      // it from the address anyway, which is already the correct upstream.
      headers: {
        "user-agent": c.req.header("user-agent") ?? "Mozilla/5.0 (compatible)",
        accept: c.req.header("accept") ?? "*/*",
      },
      // Nor is there anyone to wait for the site once the app has given up.
      signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(TIME_LIMIT_MS)]),
    });
    if (!upstream) return c.json({ error: "The site sent the app somewhere else" }, 502);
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
    console.error(`Proxy error for ${target.href}:`, msg);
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
