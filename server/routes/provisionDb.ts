import { Hono } from "hono";
import { Webhook } from "svix";

import { ApiError } from "../../api/_shared/auth";
import { deleteDatabase, setting } from "../lib/user-database";
import { maxBodyBytes } from "../middleware/bodySize";
import type { AppVariables } from "../types";

/** Far above what Clerk says about a user, which is a few KB. */
const MAX_BODY_BYTES = 256 * 1024;

/**
 * What Clerk says of its users. Each may come late, more than once and in any order, and again
 * after an answer that is no success. A sign-up makes nothing: the app's first request does.
 */
const HANDLERS: Record<string, (userId: string) => Promise<unknown>> = {
  "user.deleted": deleteDatabase,
};

// The signature is verified against the RAW request body (svix requires the exact
// payload bytes), so this route is unauthenticated by bearer token by design.
export const provisionDbRoute = new Hono<{ Variables: AppVariables }>().post(
  "/api/provision-db",
  maxBodyBytes(MAX_BODY_BYTES),
  async (c) => {
    const secret = setting("CLERK_WEBHOOK_SECRET");
    const svixId = c.req.header("svix-id");
    const svixTimestamp = c.req.header("svix-timestamp");
    const svixSignature = c.req.header("svix-signature");
    if (!svixId || !svixTimestamp || !svixSignature) {
      throw new ApiError(401, "Missing webhook signature headers");
    }

    const payload = await c.req.text();
    let event: unknown;
    try {
      event = new Webhook(secret).verify(payload, {
        "svix-id": svixId,
        "svix-timestamp": svixTimestamp,
        "svix-signature": svixSignature,
      });
    } catch (err) {
      console.error("[provision] Webhook verification failed:", err);
      throw new ApiError(401, "Invalid webhook signature");
    }

    const evt = event as { type?: string; data?: { id?: string } };
    const handle = HANDLERS[evt?.type ?? ""];
    if (!handle) return c.json({ ok: true, ignored: true });
    const userId = evt.data?.id;
    if (!userId) {
      throw new ApiError(400, "Missing user ID");
    }

    await handle(userId);
    return c.json({ ok: true });
  },
);
