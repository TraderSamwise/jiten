import { Hono } from "hono";

import { ApiError } from "../../api/_shared/auth";
import { authMiddleware } from "../middleware/auth";
import { limitTokens } from "../middleware/rateLimit";
import { hashUserId } from "../lib/hashUserId";
import type { AppVariables } from "../types";

/** The app gets another as soon as the database refuses this one, see db/turso-client.ts. */
const LIFETIME = "7d";
/** For a build from before 28 December 2026, which goes on with the first token it gets. */
const LIFETIME_WITHOUT_RENEWAL = "180d";

// Mints a per-user scoped Turso auth token. The user's DB name is derived
// deterministically from the Clerk user id (hashUserId).
export const tursoTokenRoute = new Hono<{ Variables: AppVariables }>().post(
  "/api/turso-token",
  authMiddleware,
  limitTokens,
  async (c) => {
    const org = process.env.TURSO_ORG;
    const apiToken = process.env.TURSO_API_TOKEN;
    if (!org || !apiToken) {
      console.error("[turso-token] Missing env vars");
      throw new ApiError(500, "Server misconfigured");
    }

    const dbName = hashUserId(c.get("userId"));
    const expiration = c.req.query("renews") ? LIFETIME : LIFETIME_WITHOUT_RENEWAL;
    const response = await fetch(
      `https://api.turso.tech/v1/organizations/${org}/databases/${dbName}/auth/tokens?expiration=${expiration}&authorization=full-access`,
      { method: "POST", headers: { Authorization: `Bearer ${apiToken}` } },
    );

    if (!response.ok) {
      const body = await response.text();
      console.error("[turso-token] Turso API error", response.status, body.slice(0, 500));
      throw new ApiError(500, `Turso API error ${response.status}`);
    }

    const data = (await response.json()) as { jwt?: string };
    return c.json({ jwt: data.jwt });
  },
);
