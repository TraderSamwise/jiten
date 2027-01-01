import { verifyToken } from "@clerk/backend";
import { TokenVerificationErrorReason } from "@clerk/backend/errors";
import { decodeJwt, verifyJwt } from "@clerk/backend/jwt";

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

/** Clerk's reasons that a `CLERK_JWT_KEY` gives too if it is not the key that Clerk signs with now. */
const MAYBE_THE_KEY: unknown[] = [
  TokenVerificationErrorReason.TokenInvalidSignature,
  TokenVerificationErrorReason.TokenVerificationFailed,
  TokenVerificationErrorReason.LocalJWKMissing,
  TokenVerificationErrorReason.JWKFailedToResolve,
];

function refusalOf(err: unknown, token: string): ApiError {
  console.error("[api-auth] Token verification failed:", err);
  return isTokenRefused(err, token)
    ? new ApiError(401, "Your sign-in is no longer valid. Sign in again.")
    : new ApiError(503, "Could not check your sign-in. Try again in a moment.");
}

/**
 * Verify a bare Clerk session token, without assumptions on how it came: the core shared by the Vercel handlers and the
 * Hono middleware. With Clerk's public key in `CLERK_JWT_KEY` that needs no request to Clerk.
 */
export async function verifyClerkToken(token: string): Promise<VerifiedApiUser> {
  const jwtKey = process.env.CLERK_JWT_KEY?.trim();
  if (jwtKey) {
    try {
      // Not `verifyToken()`, which notes the key for each key id that a token names, for good.
      return { userId: (await verifyJwt(token, { key: jwtKey })).sub };
    } catch (err) {
      const { reason } = err as { reason?: unknown };
      if (!MAYBE_THE_KEY.includes(reason)) throw refusalOf(err, token);
      console.warn("[api-auth] Not signed with CLERK_JWT_KEY, asking Clerk:", reason);
    }
  }

  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) {
    console.error("[api-auth] Missing CLERK_SECRET_KEY");
    throw new ApiError(500, "Something went wrong on our side. Please try again later.");
  }
  try {
    return { userId: (await verifyToken(token, { secretKey })).sub };
  } catch (err) {
    throw refusalOf(err, token);
  }
}
