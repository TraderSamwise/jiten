/** Clerk's own check of a session token. Only the network under it is faked. */
import { generateKeyPairSync, sign } from "node:crypto";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { verifyClerkToken } from "./auth";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** Clerk remembers a key by its id, so each test signs with another one. */
let keys = 0;
const token = (expiresIn: number) => {
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: "user", iat: now - 60, nbf: now - 60, exp: now + expiresIn };
  const signed = `${part({ alg: "RS256", typ: "JWT", kid: `key-${++keys}` })}.${part(payload)}`;
  return `${signed}.${sign("sha256", Buffer.from(signed), privateKey).toString("base64url")}`;
};
const keyOfThisToken = async () =>
  Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: `key-${keys}` }] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("CLERK_SECRET_KEY", "sk_test_fake");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const check = async (sessionToken: string, answer: () => Promise<Response>) => {
  vi.stubGlobal("fetch", vi.fn(answer));
  const refusal = verifyClerkToken(sessionToken).then(
    () => null,
    (err) => ({ status: err.status, message: err.message }),
  );
  // Clerk waits between its attempts.
  await vi.advanceTimersByTimeAsync(60_000);
  return refusal;
};

test.each<[string, () => Promise<Response>]>([
  ["there is no connection", () => Promise.reject(new TypeError("fetch failed"))],
  ["it answers with an error", async () => Response.json({ errors: [] }, { status: 503 })],
  ["a host answers for it", async () => new Response("<html>", { status: 503 })],
  ["a host answers with nothing", async () => new Response("", { status: 502 })],
  ["a host answers with a page", async () => new Response("<html>")],
])("the sign-in is not at fault when %s", async (_, answer) => {
  expect(await check(token(60), answer)).toEqual({
    status: 503,
    message: expect.stringMatching(/could not check your sign-in.*Try again/i),
  });
});

const otherKeys = async () =>
  Response.json({ keys: [{ kid: "other", kty: "RSA", n: "AQAB", e: "AQAB" }] });

test.each([
  ["is signed with an unknown key", token(60)],
  ["is not a token", "token"],
  ["cannot be parsed", "a.b.c"],
])("a session that %s has to be signed in again", async (_, sessionToken) => {
  expect(await check(sessionToken, otherKeys)).toEqual({
    status: 401,
    message: expect.stringMatching(/Sign in again/),
  });
});

test("a session that is signed with the key and has time left is accepted", async () => {
  // Clerk looks at the dates last, by when `check` has let a minute go by.
  expect(await check(token(120), keyOfThisToken)).toBeNull();
});

const reasonLogged = () =>
  (vi.mocked(console.error).mock.calls[0][1] as { reason?: string }).reason;

test("a session with another signature has to be signed in again", async () => {
  const forged = token(120).replace(/[^.]+$/, "c2ln");
  expect(await check(forged, keyOfThisToken)).toMatchObject({ status: 401 });
  expect(reasonLogged()).toBe("token-invalid-signature");
});

test("a session that has expired has to be signed in again", async () => {
  expect(await check(token(-30), keyOfThisToken)).toMatchObject({ status: 401 });
  expect(reasonLogged()).toBe("token-expired");
});

describe("with Clerk's public key in the settings", () => {
  const pemOf = (key: typeof publicKey) => key.export({ type: "spki", format: "pem" }).toString();
  const noRequest = () => expect.unreachable();

  test.each([
    ["as it is", (pem: string) => pem],
    ["in one line", (pem: string) => pem.replace(/\n/g, "")],
    ["with a line break too many", (pem: string) => `\n${pem}\n\n`],
  ])("a session is accepted without a request, the key %s", async (_, written) => {
    vi.stubEnv("CLERK_JWT_KEY", written(pemOf(publicKey)));
    vi.stubEnv("CLERK_SECRET_KEY", "");
    expect(await check(token(120), noRequest)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  test.each([
    ["has expired", () => token(-30)],
    ["is not a token", () => "token"],
  ])("one that %s is refused without a request", async (_, sessionToken) => {
    vi.stubEnv("CLERK_JWT_KEY", pemOf(publicKey));
    expect(await check(sessionToken(), noRequest)).toMatchObject({ status: 401 });
    expect(fetch).not.toHaveBeenCalled();
  });

  /** Signed with the key of Clerk's list, or with none, and naming the key `kid`. */
  const named = (kid: string, alg = "RS256", signer = privateKey) => {
    const now = Math.floor(Date.now() / 1000);
    const payload = { sub: "user", iat: now - 60, nbf: now - 60, exp: now + 120 };
    const signed = `${part({ alg, typ: "JWT", kid })}.${part(payload)}`;
    return `${signed}.${sign("sha256", Buffer.from(signed), signer).toString("base64url")}`;
  };

  test("no key is noted for what a token says of it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("CLERK_JWT_KEY", pemOf(publicKey));
    for (let i = 0; i < 5; i++)
      expect(await check(named(`made-up-${i}`, "none"), noRequest)).toMatchObject({ status: 401 });
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    expect(await check(named("last", "RS256", other), otherKeys)).toMatchObject({ status: 401 });
    // Clerk names all the keys that it has noted when it does not find one.
    expect(String(vi.mocked(console.error).mock.calls.at(-1)![1])).not.toContain("made-up");
  });

  test("a key that Clerk no longer lists is not accepted for long", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("CLERK_JWT_KEY", pemOf(publicKey));
    const second = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const secondKey = { ...second.publicKey.export({ format: "jwk" }), kid: "second" };
    const ofSecond = () => named("second", "RS256", second.privateKey);
    const listed = async () => Response.json({ keys: [secondKey] });
    expect(await check(ofSecond(), listed)).toBeNull();
    expect(await check(named("another", "none"), listed)).toMatchObject({ status: 401 });
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(await check(ofSecond(), otherKeys)).toMatchObject({ status: 401 });
  });

  test.each([
    ["is another", () => pemOf(generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey)],
    ["is none", () => "not a key"],
  ])("if the key %s, Clerk is asked as without it", async (_, key) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("CLERK_JWT_KEY", key());
    expect(await check(token(120), keyOfThisToken)).toBeNull();
    expect(fetch).toHaveBeenCalled();
    const forged = token(120).replace(/[^.]+$/, "c2ln");
    expect(await check(forged, keyOfThisToken)).toMatchObject({ status: 401 });
  });
});
