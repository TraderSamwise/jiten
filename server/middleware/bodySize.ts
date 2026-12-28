import type { MiddlewareHandler } from "hono";

import type { AppVariables } from "../types";

/**
 * Refuses a request body of more than `limit` bytes, by what arrives and not only by the
 * length that the sender states. Put it after the sign-in check, as it reads the body.
 *
 * Not hono's `bodyLimit`: that puts a stream of its own in place of the body, and under the
 * Node adapter used on Vercel (see api/[...route].ts) the first read of it never ended.
 * `arrayBuffer()` reads the request as `json()` does, and what follows gets hono's copy.
 */
export const maxBodyBytes = (limit: number): MiddlewareHandler<{ Variables: AppVariables }> => {
  return async (c, next) => {
    const isTooLarge =
      Number(c.req.header("content-length")) > limit ||
      (await c.req.arrayBuffer()).byteLength > limit;
    if (isTooLarge) return c.json({ error: "Request body is too large" }, 413);
    await next();
  };
};
