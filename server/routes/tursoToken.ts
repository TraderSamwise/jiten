import { Hono } from "hono";

import { accessTo } from "../lib/user-database";
import { authMiddleware } from "../middleware/auth";
import { limitTokens } from "../middleware/rateLimit";
import type { AppVariables } from "../types";

/** Tells the app which database is the user's, with a token for it. */
export const tursoTokenRoute = new Hono<{ Variables: AppVariables }>().post(
  "/api/turso-token",
  authMiddleware,
  limitTokens,
  async (c) => c.json(await accessTo(c.get("userId"))),
);
