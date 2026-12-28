import { verifyToken } from "@clerk/backend";
import { TokenVerificationErrorReason } from "@clerk/backend/errors";

/** Clerk's reasons that say nothing about the token: its keys could not be loaded. */
const NOT_THE_TOKEN: unknown[] = [
  TokenVerificationErrorReason.RemoteJWKFailedToLoad,
  TokenVerificationErrorReason.RemoteJWKInvalid,
  TokenVerificationErrorReason.RemoteJWKMissing,
  TokenVerificationErrorReason.InvalidSecretKey,
];

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface VerifiedApiUser {
  userId: string;
}

// Verify a bare Clerk session token (no transport assumptions) — the req/res-free
// core shared by the Vercel handlers and the Hono auth middleware.
export async function verifyClerkToken(token: string): Promise<VerifiedApiUser> {
  const clerkSecretKey = process.env.CLERK_SECRET_KEY;
  if (!clerkSecretKey) {
    console.error("[api-auth] Missing CLERK_SECRET_KEY");
    throw new ApiError(500, "Server misconfigured");
  }

  try {
    const payload = await verifyToken(token, { secretKey: clerkSecretKey });
    return { userId: payload.sub };
  } catch (err) {
    console.error("[api-auth] Token verification failed:", err);
    // A failed connection has no reason, and neither has a token that cannot be parsed.
    const reason = (err as { reason?: unknown } | null)?.reason;
    const isUnreadable = err instanceof SyntaxError;
    if (reason ? NOT_THE_TOKEN.includes(reason) : !isUnreadable) {
      throw new ApiError(503, "Could not check your sign-in. Try again in a moment.");
    }
    throw new ApiError(401, "Your sign-in is no longer valid. Sign in again.");
  }
}
