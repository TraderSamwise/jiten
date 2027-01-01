import { createHmac } from "node:crypto";
import type { MiddlewareHandler } from "hono";

import { OpenAiRefusedError } from "../../api/_shared/openai";
import {
  consumeDailyUserQuota,
  consumeGlobalDailyQuota,
  countRequest,
  getEndpointCost,
  getUtcDay,
  GlobalQuotaExceededError,
  giveBackDailyQuota,
  rateLimitHeaders,
  type ApiQuotaEndpoint,
} from "../../api/_shared/rate-limit";
import { isNewAccount } from "../lib/account-age";
import type { AppVariables } from "../types";

// Consume the caller's daily quota for an endpoint and emit the X-RateLimit-*
// headers. Runs after authMiddleware (needs userId). A QuotaExceededError thrown
// here is mapped (with headers) by app.onError.
//
// What the user asked for within a minute is counted first, then the per-user quota, and the
// service-wide counter last: it is a shared budget, so a request that the caller's own limits
// already refuse must not spend any of it.
//
// What OpenAI or the service-wide limit turned away is given back for the day, but still counts
// within the minute.
export const rateLimit =
  (endpoint: ApiQuotaEndpoint): MiddlewareHandler<{ Variables: AppVariables }> =>
  async (c, next) => {
    await countRequest("ai", c.get("userId"), getEndpointCost(endpoint));
    const isNew = await isNewAccount(c.get("userId"));
    const quota = await consumeDailyUserQuota(c.get("userId"), endpoint, isNew);
    for (const [k, v] of Object.entries(rateLimitHeaders(quota))) c.header(k, v);
    const giveBack = async (countedFor: "user" | "all") => {
      try {
        await giveBackDailyQuota(c.get("userId"), quota, countedFor);
        c.header("X-RateLimit-Remaining", String(quota.remaining + quota.cost));
      } catch (err) {
        console.error("[quota] Could not give back what a refused request cost:", err);
      }
    };
    try {
      await consumeGlobalDailyQuota(getEndpointCost(endpoint));
    } catch (err) {
      if (err instanceof GlobalQuotaExceededError) await giveBack("user");
      throw err;
    }
    await next();
    if (c.error instanceof OpenAiRefusedError) await giveBack("all");
  };

/** For the sync's token. Runs after authMiddleware. */
export const limitTokens: MiddlewareHandler<{ Variables: AppVariables }> = async (c, next) => {
  await countRequest("tursoToken", c.get("userId"));
  await next();
};

/** An IPv6 connection has 2^64 addresses to choose from, so only its first half names it. */
function networkOf(address: string): string {
  if (address.includes(".")) return address.slice(address.lastIndexOf(":") + 1);
  if (!address.includes(":")) return address;
  const [before, after = []] = address
    .toLowerCase()
    .split("::")
    .map((part) => part.split(":").filter(Boolean));
  const zeros = Array(Math.max(0, 8 - before.length - after.length)).fill("0");
  return [...before, ...zeros, ...after]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
}

/**
 * For the proxy, which knows no user. Vercel sets this header itself, whatever the client sent.
 * The address is not stored, only a keyed hash of it, which is another one each day.
 */
export const limitProxy: MiddlewareHandler = async (c, next) => {
  const address = c.req.header("x-vercel-forwarded-for")?.split(",")[0].trim();
  if (address) {
    const who = createHmac("sha256", process.env.TURSO_QUOTA_DB_TOKEN ?? "")
      .update(`${getUtcDay()} ${networkOf(address)}`)
      .digest("base64url");
    await countRequest("proxy", who);
  }
  await next();
};
