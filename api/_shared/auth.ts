import { verifyToken } from "@clerk/backend";
import { TokenVerificationErrorReason } from "@clerk/backend/errors";
import { decodeJwt } from "@clerk/backend/jwt";

/** Clerk's reasons that say nothing about the token: its keys could not be loaded. */
const NOT_THE_TOKEN: unknown[] = [
  TokenVerificationErrorReason.RemoteJWKFailedToLoad,
  TokenVerificationErrorReason.RemoteJWKInvalid,
  TokenVerificationErrorReason.RemoteJWKMissing,
  TokenVerificationErrorReason.InvalidSecretKey,
];

function isTokenRefused(err: unknown, token: string): boolean {
  const reason = (err as { reason?: unknown } | null)?.reason;
  if (reason) return !NOT_THE_TOKEN.includes(reason);
  // Without a reason the keys did not arrive, or the token cannot be parsed. Both can
  // be a SyntaxError, as Clerk also parses the error page of a host.
  try {
    decodeJwt(token);
    return false;
  } catch {
    return true;
  }
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** For the app to tell it from others. */
    readonly code?: string,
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
    throw new ApiError(500, "Something went wrong on our side. Please try again later.");
  }

  try {
    const payload = await verifyToken(token, { secretKey: clerkSecretKey });
    return { userId: payload.sub };
  } catch (err) {
    console.error("[api-auth] Token verification failed:", err);
    if (isTokenRefused(err, token)) {
      throw new ApiError(401, "Your sign-in is no longer valid. Sign in again.");
    }
    throw new ApiError(503, "Could not check your sign-in. Try again in a moment.");
  }
}
