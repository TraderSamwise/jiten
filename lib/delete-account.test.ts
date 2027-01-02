/**
 * The real Clerk library over a network made up here: what it does with a request that fails
 * is the point, and it is not the same on a phone as in a browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clerkErrorMessage } from "./clerk-errors";
import { accountDeletion, OldSignInError, UnclearAccountError } from "./delete-account";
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
  factors: [] as object[],
  secrets: [] as string[],
  wantsMore: false,
  silent: false,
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
const PASSWORD = { strategy: "password" };
const CODE = { strategy: "email_code", email_address_id: "e1", safe_identifier: "a**@x.org" };
/** As Clerk's server answers for a session whose owner has to show again who they are. */
function verify(pathname: string, body: URLSearchParams) {
  const said = (status: string) =>
    json({
      response: {
        object: "session_verification",
        id: "v1",
        status,
        level: "first_factor",
        session: client().sessions[0] ?? null,
        supported_first_factors: net.factors,
      },
      client: client(),
    });
  if (net.silent) return new Promise<Response>(() => {});
  if (!pathname.startsWith("/v1/client/sessions/s1/verify")) return json({}, 404);
  if (!net.exists || !net.hasSession)
    return json({ errors: [{ code: "resource_not_found", message: "gone" }] }, 404);
  if (!pathname.endsWith("/attempt_first_factor")) {
    if (pathname.endsWith("/prepare_first_factor"))
      net.secrets.push(`to ${body.get("email_address_id")}`);
    return said("needs_first_factor");
  }
  const secret = body.get("password") ?? body.get("code") ?? "";
  net.secrets.push(`${body.get("strategy")} ${secret}`);
  if (secret !== "right") {
    const code = body.has("password") ? "form_password_incorrect" : "form_code_incorrect";
    return json({ errors: [{ code, message: "no", meta: {} }] }, 422);
  }
  net.ages = [0, (net.ages as number[])[1]];
  return said(net.wantsMore ? "needs_second_factor" : "complete");
}
async function answer(to: string | URL, { body }: RequestInit = {}) {
  const { pathname, searchParams } = new URL(String(to));
  net.sent.push(`${searchParams.get("_method") ?? ""} ${pathname}`);
  if (net.down) throw new TypeError("Network request failed");
  if (pathname.endsWith("/environment")) return json(environment);
  if (pathname.endsWith("/tokens"))
    return net.exists && net.hasSession
      ? json({ jwt: newToken({ name: "一ü?>", fva: net.ages, sub: net.owner }) })
      : json({ errors: [{ code: "resource_not_found", message: "gone" }] }, 404);
  if (pathname.includes("/verify"))
    return verify(pathname, new URLSearchParams(String(body ?? "")));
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
    Object.assign(net, { factors: [PASSWORD, CODE], secrets: [], wantsMore: false, silent: false });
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
        ...clerk.session,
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

  describe("with a sign-in of long ago", () => {
    beforeEach(() => void (net.ages = [5000, -1]));
    const failureOf = (work: Promise<unknown>) =>
      work.then(
        () => "none",
        (err) => clerkErrorMessage(err, "unknown"),
      );

    it.each([
      ["password", "right", "password right"],
      ["code", " right ", "email_code right"],
    ] as const)("goes on once the %s was right", async (way, secret, sent) => {
      const deletion = accountDeletion(clerk, "ann");
      await expect(deletion.check()).rejects.toThrow(OldSignInError);
      const owner = await deletion.askOwner();
      expect(owner).toMatchObject({ ways: ["password", "code"], email: "a**@x.org" });
      await owner.prove(way, secret);
      expect(net.secrets).toEqual([sent]);
      await deletion.check(true);
      await deletion.run();
      expect(net.exists).toBe(false);
    });

    it.each([
      ["password", /^That password is not right.*have a code sent/],
      ["code", /^That code is not right/],
    ] as const)("does not go on after a wrong %s", async (way, words) => {
      const deletion = accountDeletion(clerk, "ann");
      const owner = await deletion.askOwner();
      expect(await failureOf(owner.prove(way, "wrong"))).toMatch(words);
      await expect(deletion.check()).rejects.toThrow(OldSignInError);
      // Nor would it if the dialog took it for right.
      await expect(deletion.check(true)).rejects.toThrow(OldSignInError);
      expect(wasAsked()).toBe(false);
    });

    it("does not take a password for enough if Clerk wants more", async () => {
      const owner = await accountDeletion(clerk, "ann").askOwner();
      net.wantsMore = true;
      await expect(owner.prove("password", "right")).rejects.toThrow(/sign out, sign in again/);
    });

    it("says so if the session has ended elsewhere", async () => {
      const deletion = accountDeletion(clerk, "ann");
      const owner = await deletion.askOwner();
      net.hasSession = false;
      for (const work of [owner.prove("password", "right"), owner.sendCode(), deletion.askOwner()])
        expect(await failureOf(work)).toBe("You are no longer signed in to this account.");
    });

    it("does not wait for ever for an answer", async () => {
      vi.useFakeTimers();
      const owner = await accountDeletion(clerk, "ann").askOwner();
      net.silent = true;
      const failure = failureOf(owner.prove("password", "right"));
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await failure).toMatch(/could not be reached/);
    });

    it("sends a code to the address of the account", async () => {
      const owner = await accountDeletion(clerk, "ann").askOwner();
      await owner.sendCode();
      expect(net.secrets).toEqual(["to e1"]);
    });

    it("asks for the code alone if the account has no password", async () => {
      net.factors = [CODE];
      expect((await accountDeletion(clerk, "ann").askOwner()).ways).toEqual(["code"]);
    });

    it.each([[[]], [[{ strategy: "passkey" }]], [[{ strategy: "email_code" }]]])(
      "leaves only a new sign-in if the account has neither (%j)",
      async (factors) => {
        net.factors = factors;
        await expect(accountDeletion(clerk, "ann").askOwner()).rejects.toThrow(
          /sign out, sign in again/,
        );
      },
    );

    it("does not mind a second factor of long ago once the first is renewed", async () => {
      net.ages = [5000, 5000];
      const deletion = accountDeletion(clerk, "ann");
      await (await deletion.askOwner()).prove("password", "right");
      await expect(deletion.check()).rejects.toThrow(OldSignInError);
      await deletion.check(true);
    });

    it("proves nothing for another account that has signed in since", async () => {
      const deletion = accountDeletion(clerk, "ann");
      const owner = await deletion.askOwner();
      await owner.prove("password", "right");
      net.owner = "ben";
      await expect(deletion.check(true)).rejects.toThrow(UnclearAccountError);
      await expect(accountDeletion(clerk, "ben").askOwner()).rejects.toThrow(/no longer signed in/);
      expect(wasAsked()).toBe(false);
    });

    it.each([true, false])("says so without a connection (online: %s)", async (on) => {
      vi.useFakeTimers();
      const owner = await accountDeletion(clerk, "ann").askOwner();
      Object.assign(net, { down: true, online: on });
      for (const request of [
        () => owner.prove("password", "right"),
        () => owner.sendCode(),
        () => accountDeletion(clerk, "ann").askOwner(),
      ]) {
        const failure = failureOf(request());
        await vi.advanceTimersByTimeAsync(20_000);
        expect(await failure).toMatch(/could not be reached/);
      }
    });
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
      await expect(accountDeletion(clerk, "ann").check()).rejects.toThrow(OldSignInError);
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
