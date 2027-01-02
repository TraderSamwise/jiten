/**
 * The real Clerk library over a network made up here: what it does with a request that fails
 * is the point, and it is not the same on a phone as in a browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountDeletion, UnclearAccountError } from "./delete-account";
import { forgetTursoToken } from "./turso-token";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { removeItem: async () => {} },
}));

const net = vi.hoisted(() => ({
  /** What becomes of the request that deletes the account. */
  fate: "answered" as
    | "answered"
    | "answered without the client"
    | "refused"
    | "session ended"
    | "unsent"
    | "answer lost"
    | "never answered",
  /** The account can still be there without it. */
  hasSession: true,
  refusal: { code: "x", long_message: "Not allowed" },
  down: false,
  online: true,
  exists: true,
  canDeleteSelf: true,
  hasPassword: true,
  /** What Clerk's tokens say of the minutes since each factor was verified. */
  ages: undefined as unknown,
  /** Whose session it is by then. */
  owner: "ann",
  sent: [] as string[],
}));

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const seconds = Math.floor(Date.now() / 1000);
const claims = { sub: "ann", sid: "s1", iat: seconds, nbf: seconds - 5, exp: seconds + 60 };
const newToken = (extra = {}) =>
  [encode({ alg: "RS256", typ: "JWT" }), encode({ ...claims, iss: "x", ...extra }), "c2ln"].join(
    ".",
  );
const jwt = newToken();
function client() {
  const now = Date.now();
  const dates = { created_at: now, updated_at: now };
  const session = {
    ...dates,
    object: "session",
    id: "s1",
    status: "active",
    user: {
      ...dates,
      object: "user",
      id: "ann",
      delete_self_enabled: net.canDeleteSelf,
      password_enabled: net.hasPassword,
    },
    last_active_at: now,
    expire_at: now + 1e9,
    abandon_at: now + 1e9,
    last_active_token: { object: "token", jwt },
    public_user_data: {},
  };
  const sessions = net.exists && net.hasSession ? [session] : [];
  return { ...dates, object: "client", id: "c", sessions, last_active_session_id: sessions[0]?.id };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const environment = {
  auth_config: {},
  display_config: {},
  user_settings: { attributes: {}, social: {}, sign_in: {}, sign_up: {} },
  organization_settings: {},
  commerce_settings: { billing: { user: {}, organization: {} } },
};
async function answer(to: string | URL) {
  const { pathname, searchParams } = new URL(String(to));
  net.sent.push(`${searchParams.get("_method") ?? ""} ${pathname}`);
  if (net.down) throw new TypeError("Network request failed");
  if (pathname.endsWith("/environment")) return json(environment);
  if (pathname.endsWith("/tokens"))
    return net.exists && net.hasSession
      ? json({ jwt: newToken({ name: "一ü?>", fva: net.ages, sub: net.owner }) })
      : json({ errors: [{ code: "resource_not_found", message: "gone" }] }, 404);
  if (pathname.endsWith("/me")) {
    if (net.fate === "refused") return json({ errors: [net.refusal] }, 403);
    if (net.fate === "session ended") {
      net.hasSession = false;
      return json({ errors: [{ code: "authentication_invalid", message: "no session" }] }, 401);
    }
    if (net.fate === "never answered") return new Promise<Response>(() => {});
    if (net.fate !== "unsent") net.exists = false;
    if (!net.fate.startsWith("answered")) throw new TypeError("Network request failed");
    const response = { object: "user", id: "ann", deleted: true };
    return json({ response, client: net.fate === "answered" ? client() : null });
  }
  return json({ response: client() });
}
const wasAsked = () => net.sent.some((request) => request.startsWith("DELETE"));

describe.each(["web", "native"] as const)("deleting the account on %s", (platform) => {
  let clerk: any;
  async function load() {
    const { Clerk } = await import("@clerk/clerk-js/headless");
    clerk = new Clerk(`pk_test_${btoa("fake.clerk.accounts.dev$")}`);
    await clerk.load({ standardBrowser: false });
    expect(clerk.user.id).toBe("ann");
    net.sent = [];
  }
  beforeEach(async () => {
    vi.resetModules();
    for (const level of ["log", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation(() => {});
    Object.assign(net, { fate: "answered", down: false, online: true, exists: true, sent: [] });
    Object.assign(net, {
      canDeleteSelf: true,
      hasPassword: true,
      ages: undefined,
      owner: "ann",
      hasSession: true,
      refusal: { code: "x", long_message: "Not allowed" },
    });
    vi.stubGlobal("fetch", answer);
    vi.stubGlobal("window", globalThis);
    // React Native's says no more than this.
    const phone = { product: "ReactNative" };
    const browser = {
      userAgent: "Mozilla/5.0 Chrome/140",
      get onLine() {
        return net.online;
      },
    };
    vi.stubGlobal("navigator", platform === "web" ? browser : phone);
    await load();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is over once Clerk has confirmed it", async () => {
    await accountDeletion(clerk, "ann").run();
    expect(net.exists).toBe(false);
    expect(clerk.user).toBeFalsy();
  });

  it("needs no password of an account that has none, only a sign-in just before", async () => {
    Object.assign(net, { hasPassword: false, ages: [6, -1] });
    await load();
    expect(clerk.user.passwordEnabled).toBe(false);
    await expect(accountDeletion(clerk, "ann").check()).rejects.toThrow(/sign out, sign in again/);
    net.ages = [0, -1];
    await accountDeletion(clerk, "ann").check();
    await accountDeletion(clerk, "ann").run();
    expect(net.exists).toBe(false);
  });

  it("is over too if Clerk's answer does not say who is still signed in", async () => {
    net.fate = "answered without the client";
    await accountDeletion(clerk, "ann").run();
    expect(net.exists).toBe(false);
    // Or the app would go on showing the account.
    expect(clerk.user).toBeFalsy();
  });

  it("passes a refusal on", async () => {
    net.fate = "refused";
    const failure = await accountDeletion(clerk, "ann")
      .run()
      .catch((err: Error) => err);
    expect(failure).not.toBeInstanceOf(UnclearAccountError);
    expect((failure as Error).message).toBe("Not allowed");
  });

  it("says what to do if Clerk wants a recent sign-in", async () => {
    net.fate = "refused";
    net.refusal = { code: "session_reverification_required", long_message: "More verification" };
    await expect(accountDeletion(clerk, "ann").run()).rejects.toThrow(/sign in again/);
  });

  it.each([true, false])("does not take an unsent request for success (online: %s)", async (on) => {
    net.fate = "unsent";
    net.online = on;
    await expect(accountDeletion(clerk, "ann").run()).rejects.toThrow(UnclearAccountError);
    expect(wasAsked()).toBe(true);
  });

  it.each([true, false])("claims nothing false if the answer was lost (online: %s)", async (on) => {
    net.fate = "answer lost";
    net.online = on;
    const failure = await accountDeletion(clerk, "ann")
      .run()
      .catch((err: Error) => err);
    // Only a browser that is online says that there was no answer. The others go on to ask.
    if (platform === "web" && on) expect(failure).toBeInstanceOf(UnclearAccountError);
    else expect(failure).toBeUndefined();
    expect(net.exists).toBe(false);
  });

  it("does not take a session that ended for a deleted account", async () => {
    net.fate = "session ended";
    await expect(accountDeletion(clerk, "ann").run()).rejects.toThrow(UnclearAccountError);
    expect(net.exists).toBe(true);
  });

  it("does not ask for it if the session ended before", async () => {
    net.hasSession = false;
    const failure = await accountDeletion(clerk, "ann")
      .run()
      .catch((err: Error) => err);
    expect(failure).toBeInstanceOf(UnclearAccountError);
    expect((failure as Error).message).toMatch(
      /may no longer be in the cloud.*still on this device/,
    );
    expect(wasAsked()).toBe(false);
  });

  it("does not ask for it if another account is signed in by then", async () => {
    net.owner = "ben";
    await expect(accountDeletion(clerk, "ann").check()).rejects.toThrow(UnclearAccountError);
    await expect(accountDeletion(clerk, "ann").run()).rejects.toThrow(UnclearAccountError);
    expect(wasAsked()).toBe(false);
  });

  it.each([
    ["of its own", () => newToken()],
    ["of the other one", () => newToken({ sub: "ben" })],
    ["that cannot be read", () => "a.b.c"],
  ])("deletes no other account that signs in meanwhile, with a token %s", async (_, token) => {
    const remove = vi.fn();
    const own = { ...clerk.user, deleteSelfEnabled: true, delete: remove };
    const fake = {
      user: own,
      session: {
        getToken: async () => {
          fake.user = { ...own, id: "ben" };
          return token();
        },
      },
      setActive: async () => {},
    };
    await expect(accountDeletion(fake, "ann").run()).rejects.toThrow(UnclearAccountError);
    expect(remove).not.toHaveBeenCalled();
  });

  it("does not ask for it without a connection", async () => {
    vi.useFakeTimers();
    net.down = true;
    const outcome = accountDeletion(clerk, "ann")
      .run()
      .catch((err: Error) => err);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await outcome).toBeInstanceOf(Error);
    expect(await outcome).not.toBeInstanceOf(UnclearAccountError);
    expect(wasAsked()).toBe(false);
  });

  it.each(["unsent", "never answered"] as const)(
    "does not take a sign-out meanwhile for a deleted account (%s)",
    async (fate) => {
      vi.useFakeTimers();
      net.fate = fate;
      net.online = false;
      const { user } = clerk;
      const askFor = user.delete;
      user.delete = async () => {
        // As `signOut()` of lib/auth.tsx does it.
        await forgetTursoToken("ann");
        net.hasSession = false;
        await clerk.signOut();
        return askFor();
      };
      const outcome = accountDeletion(clerk, "ann")
        .run()
        .catch((err: Error) => err);
      await vi.advanceTimersByTimeAsync(40_000);
      expect(clerk.user).toBeFalsy();
      expect(await outcome).toBeInstanceOf(UnclearAccountError);
    },
  );

  it("does not wait for ever", async () => {
    vi.useFakeTimers();
    net.fate = "never answered";
    const outcome = accountDeletion(clerk, "ann")
      .run()
      .catch((err: Error) => err);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(await outcome).toBeInstanceOf(UnclearAccountError);
  });

  describe("beforehand", () => {
    it("asks for the session anew, though there is a token for it", async () => {
      expect(await clerk.session.getToken()).toBe(jwt);
      expect(net.sent).toEqual([]);
      await accountDeletion(clerk, "ann").check();
      expect(net.sent).toEqual([expect.stringMatching(/tokens$/)]);
    });

    it.each([true, false])("fails without a connection (online: %s)", async (on) => {
      vi.useFakeTimers();
      Object.assign(net, { down: true, online: on });
      const outcome = accountDeletion(clerk, "ann")
        .check()
        .catch((err: Error) => err);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(((await outcome) as Error).message).toMatch(/no connection|did not answer/);
      expect(await outcome).not.toBeInstanceOf(UnclearAccountError);
    });

    it("says so if the account may be gone already", async () => {
      net.exists = false;
      await expect(accountDeletion(clerk, "ann").check()).rejects.toThrow(UnclearAccountError);
    });

    it.each([
      ["just now", [0, -1]],
      ["with both factors", [5, 5]],
    ])("goes on after a sign-in %s", async (_, ages) => {
      net.ages = ages;
      await accountDeletion(clerk, "ann").check();
    });

    it.each([
      ["a while ago", [6, -1]],
      ["with a second factor a while ago", [0, 6]],
      ["days ago", [5000, 5000]],
    ])("wants a new sign-in after one %s", async (_, ages) => {
      net.ages = ages;
      await expect(accountDeletion(clerk, "ann").check()).rejects.toThrow(
        /sign out, sign in again/,
      );
      expect(wasAsked()).toBe(false);
    });

    it.each([undefined, null, "7", [], [7], ["7", "7"], [null, null], [-1, -1], { 0: 7, 1: 7 }])(
      "leaves it to the server if the token does not tell (%j)",
      async (ages) => {
        net.ages = ages;
        await accountDeletion(clerk, "ann").check();
      },
    );

    it("leaves it to the server if the token cannot be read", async () => {
      const token = vi.spyOn(clerk.session, "getToken");
      for (const unreadable of ["t", "a.%%%.c", `a.${btoa("null")}.c`, `a.${btoa("{")}.c`]) {
        token.mockResolvedValueOnce(unreadable);
        await accountDeletion(clerk, "ann").check();
      }
    });

    it("fails if users cannot delete themselves", async () => {
      net.canDeleteSelf = false;
      vi.resetModules();
      await load();
      await expect(accountDeletion(clerk, "ann").check()).rejects.toThrow(/cannot be deleted here/);
      expect(wasAsked()).toBe(false);
    });
  });
});
