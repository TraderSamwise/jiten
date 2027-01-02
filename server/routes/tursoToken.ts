import { Hono } from "hono";

import { warnOfPlanUsage } from "../lib/plan-usage";
import { accessTo } from "../lib/user-database";
import { authMiddleware } from "../middleware/auth";
import { limitTokens } from "../middleware/rateLimit";
import type { AppVariables } from "../types";

/**
 * Tells the app which database is the user's, with a token for it. An app that has nothing to send
 * says `?existing=1`, and then none is made. Older ones do not, and get theirs at once.
 */
export const tursoTokenRoute = new Hono<{ Variables: AppVariables }>().post(
  "/api/turso-token",
  authMiddleware,
  limitTokens,
  async (c) => {
    // Beside the host's answer, and also if that is a refusal: nothing goes on once this is answered.
    const looked = warnOfPlanUsage();
    try {
      return c.json(await accessTo(c.get("userId"), c.req.query("existing") === "1"));
    } finally {
      await looked;
    }
  },
);
