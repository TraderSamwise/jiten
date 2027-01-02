// @vitest-environment jsdom

/** Sign in with Apple and Google, with the real clerk-js over a server that is made up. */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  platform: "ios",
  env: { APPLE_SIGN_IN: true, GOOGLE_SIGN_IN: true },
  /** Whether the build has Apple's sheet. Those before it can get this code over the air. */
  hasSheet: true,
  timesLoaded: 0,
  /** Whether Clerk's server has answered since the page was loaded. */
  isConfirmed: true,
  signIn: undefined as any,
  signUp: undefined as any,
  setActive: undefined as any,
  apple: undefined as any,
  browser: undefined as any,
  replace: undefined as any,
  noteNothingElsewhere: undefined as any,
}));
vi.mock("react-native", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    View: Box,
    KeyboardAvoidingView: Box,
    ScrollView: Box,
    useWindowDimensions: () => ({ height: 800 }),
    TextInput: ({ accessibilityLabel, value, onChangeText }: any) => (
      <input
        aria-label={accessibilityLabel}
        value={value}
        onChange={(e) => onChangeText(e.target.value)}
      />
    ),
    Platform: {
      get OS() {
        return h.platform;
      },
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: () => null, Path: () => null }));
vi.mock("nativewind", () => ({ useColorScheme: () => ({ colorScheme: "light" }) }));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ui/pressable", () => ({
  Pressable: ({ children, onPress, disabled }: any) => (
    <button onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress, disabled }: any) => (
    <button onClick={onPress} disabled={disabled}>
      {label}
    </button>
  ),
}));
vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/native-guard", () => ({
  isNativeModuleAvailable: (name: string) => name === "ExpoAppleAuthentication" && h.hasSheet,
}));
vi.mock("@/lib/nothing-elsewhere", () => ({
  noteNothingElsewhere: (userId: string) => h.noteNothingElsewhere(userId),
}));
vi.mock("@/lib/navigation", () => ({ useSafeGoBack: () => () => {} }));
vi.mock("expo-router", () => ({ useRouter: () => ({ replace: (to: string) => h.replace(to) }) }));
vi.mock("@/lib/auth", () => ({
  withClerk: (Page: React.ComponentType) => Page,
  useAuth: () => ({ isSignedIn: false }),
  useIsAccountConfirmed: () => h.isConfirmed,
}));
vi.mock("expo-apple-authentication", () => {
  h.timesLoaded++;
  return {
    signInAsync: (options: unknown) => h.apple(options),
    AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
    AppleAuthenticationButtonType: { CONTINUE: 1 },
    AppleAuthenticationButtonStyle: { WHITE: 0, BLACK: 2 },
    AppleAuthenticationButton: ({ onPress }: any) => (
      <button onClick={onPress}>Continue with Apple</button>
    ),
  };
});
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("expo-web-browser", () => ({
  openAuthSessionAsync: (page: string, back: string) => h.browser(page, back),
}));
vi.mock("@clerk/clerk-expo", () => ({
  useSignIn: () => ({ isLoaded: true, signIn: h.signIn(), setActive: h.setActive }),
  useSignUp: () => ({ isLoaded: true, signUp: h.signUp(), setActive: h.setActive }),
}));

import SignInScreen from "@/app/sign-in";
import SignUpScreen from "@/app/sign-up";
import SsoCallbackScreen from "@/app/sso-callback";
import { startClerk, type Refusal } from "./clerk-server";

const PROVIDER_PAGE = "https://provider.example.test/sign-in";
const COMPLETE = { status: "complete", created_session_id: "old account" };
const verification = (status: string, code?: string, long_message?: string) => ({
  status: "needs_identifier",
  first_factor_verification: { status, error: code && { code, message: code, long_message } },
});
const refuse = (status: number, code: string, long_message?: string) => () => {
  throw { status, code, long_message } satisfies Refusal;
};

/** What the server says to a new sign-in, to a question about it, and to a new sign-up. */
const script: Record<"signIn" | "reload" | "signUp", () => Record<string, unknown>> = {
  signIn: () => ({}),
  reload: () => ({}),
  signUp: () => ({}),
};
let clerk: Awaited<ReturnType<typeof startClerk>>;
const requests = () => clerk.server.requests;

beforeEach(async () => {
  Object.assign(h.env, { APPLE_SIGN_IN: true, GOOGLE_SIGN_IN: true });
  Object.assign(h, {
    platform: "ios",
    hasSheet: true,
    isConfirmed: true,
    setActive: vi.fn(async () => {}),
    replace: vi.fn(),
    noteNothingElsewhere: vi.fn(async () => {}),
    apple: vi.fn(async () => ({ identityToken: "token" })),
    browser: vi.fn(async (_: string, back: string) => ({
      type: "success",
      url: `${back}?rotating_token_nonce=nonce`,
    })),
  });
  script.signIn = () => ({
    status: "needs_identifier",
    first_factor_verification: {
      status: "unverified",
      external_verification_redirect_url: PROVIDER_PAGE,
    },
  });
  script.reload = () => COMPLETE;
  script.signUp = () => ({
    status: "complete",
    created_session_id: "new account",
    created_user_id: "new user",
  });
  clerk = await startClerk(({ method, path }) => {
    if (method === "GET") return script.reload();
    return path.endsWith("sign_ups") ? script.signUp() : script.signIn();
  });
  h.signIn = () => clerk.clerk.client!.signIn;
  h.signUp = () => clerk.clerk.client!.signUp;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sees = (text: string | RegExp) => screen.findByText(text);
const press = async (label: string) => fireEvent.click(await sees(label));
const opens = (session: string) =>
  waitFor(() => expect(h.setActive).toHaveBeenCalledExactlyOnceWith({ session }));
/** Until the buttons can be pressed again. */
const isDone = () =>
  waitFor(() =>
    expect(screen.getByText("Continue with Google").closest("button")!.disabled).toBe(false),
  );
const saysNothing = async () => {
  await isDone();
  expect(screen.queryByText(/failed|could not|grant/i)).toBeNull();
  expect(h.setActive).not.toHaveBeenCalled();
};

describe("which buttons there are", () => {
  const BOTH = ["Continue with Apple", "Continue with Google"];
  async function labels(Screen: React.ComponentType = SignInScreen) {
    render(<Screen />);
    // Apple's own is loaded once it is needed.
    if (h.platform === "ios" && h.hasSheet && h.env.APPLE_SIGN_IN) await sees(BOTH[0]);
    else await act(async () => {});
    return screen.queryAllByText(/^Continue with/).map((button) => button.textContent);
  }

  // Before the others, as a package is loaded only once.
  it("none in a build without Apple's sheet, and its package is not loaded", async () => {
    h.hasSheet = false;
    expect(await labels()).toEqual([]);
    cleanup();
    expect(await labels(SignUpScreen)).toEqual([]);
    expect(h.timesLoaded).toBe(0);
  });
  it.each([
    ["sign-in", SignInScreen],
    ["sign-up", SignUpScreen],
  ])("both on the %s page", async (_, Screen) => {
    expect(await labels(Screen)).toEqual(BOTH);
    expect(h.timesLoaded).toBe(1);
  });
  it("both on the website", async () => {
    Object.assign(h, { platform: "web", hasSheet: false });
    expect(await labels()).toEqual(BOTH);
  });
  it("none without the settings", async () => {
    Object.assign(h.env, { APPLE_SIGN_IN: false, GOOGLE_SIGN_IN: false });
    expect(await labels()).toEqual([]);
    expect(screen.queryByText("or")).toBeNull();
  });
  it("none on Android", async () => {
    Object.assign(h, { platform: "android", hasSheet: false });
    expect(await labels()).toEqual([]);
  });
  it("not Google's alone on an iPhone, but on the website", async () => {
    h.env.APPLE_SIGN_IN = false;
    expect(await labels()).toEqual([]);
    cleanup();
    h.platform = "web";
    expect(await labels()).toEqual(["Continue with Google"]);
  });
});

describe("Apple's sheet on an iPhone", () => {
  const start = async () => {
    render(<SignInScreen />);
    await press("Continue with Apple");
  };

  it("signs in to the account that is there", async () => {
    script.signIn = () => COMPLETE;
    await start();
    await opens("old account");
    expect(h.noteNothingElsewhere).not.toHaveBeenCalled();
    expect(requests()).toMatchObject([
      ["POST /client/sign_ins", { strategy: "oauth_token_apple", token: "token" }],
    ]);
  });

  it("asks Apple only for the address, and for a new token each time", async () => {
    script.signIn = () => COMPLETE;
    await start();
    await isDone();
    await press("Continue with Apple");
    await waitFor(() => expect(h.apple).toHaveBeenCalledTimes(2));
    const [[first], [second]] = h.apple.mock.calls;
    expect(first.requestedScopes).toEqual([1]);
    expect(first.nonce).toBeTruthy();
    expect(second.nonce).not.toBe(first.nonce);
  });

  it("makes the account at the first sign-in", async () => {
    script.signIn = () => verification("transferable", "external_account_not_found");
    await start();
    await opens("new account");
    // The sync begins with the session, and has to know by then.
    expect(h.noteNothingElsewhere).toHaveBeenCalledExactlyOnceWith("new user");
    expect(h.noteNothingElsewhere).toHaveBeenCalledBefore(h.setActive);
    expect(requests().at(-1)).toMatchObject(["POST /client/sign_ups", { transfer: "true" }]);
  });

  it("says nothing if the user closes the sheet", async () => {
    h.apple.mockRejectedValue(Object.assign(new Error(), { code: "ERR_REQUEST_CANCELED" }));
    await start();
    await waitFor(() => expect(h.apple).toHaveBeenCalled());
    await saysNothing();
    expect(requests()).toEqual([]);
  });

  it("says what can be the matter if Apple fails", async () => {
    h.apple.mockRejectedValue(Object.assign(new Error(), { code: "ERR_REQUEST_UNKNOWN" }));
    await start();
    await sees(/Apple could not sign you in.*Apple Account/);
  });

  it("passes on why Clerk refuses", async () => {
    script.signIn = refuse(403, "authorization_invalid", "Clerk's words");
    await start();
    await sees("Clerk's words");
  });

  it("says how to go on if something is missing for an account", async () => {
    script.signIn = () => verification("transferable");
    script.signUp = () => ({ status: "missing_requirements", missing_fields: ["email_address"] });
    await start();
    await sees(/Please sign up with your email address/);
    expect(h.setActive).not.toHaveBeenCalled();
  });

  // Clerk ends without an error if it takes the device to be offline, and else fails.
  it.each([true, false])("says that there is no connection (%s)", async (isKnown) => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(!isKnown);
    clerk.server.isOnline = false;
    await start();
    await sees(/could not be reached/);

    // Lost between the sign-in and the new account.
    clerk.server.isOnline = true;
    script.signIn = () => {
      clerk.server.isOnline = false;
      return verification("transferable");
    };
    await isDone();
    await press("Continue with Apple");
    await waitFor(() => expect(requests()).toHaveLength(1));
    await sees(/could not be reached/);
    expect(h.setActive).not.toHaveBeenCalled();
  });
});

describe("Google's page in the browser sheet of an iPhone", () => {
  const start = async () => {
    render(<SignUpScreen />);
    await press("Continue with Google");
  };

  it("signs in to the account that is there", async () => {
    await start();
    await opens("old account");
    expect(requests()[0]).toMatchObject([
      "POST /client/sign_ins",
      { strategy: "oauth_google", redirect_url: "jiten://sso-callback" },
    ]);
    expect(h.browser).toHaveBeenCalledWith(PROVIDER_PAGE, "jiten://sso-callback");
  });

  it("makes the account at the first sign-in", async () => {
    script.reload = () => verification("transferable", "external_account_not_found");
    await start();
    await opens("new account");
  });

  it.each(["cancel", "dismiss"])("says nothing if the user leaves it (%s)", async (type) => {
    h.browser.mockResolvedValue({ type });
    await start();
    await waitFor(() => expect(h.browser).toHaveBeenCalled());
    await saysNothing();
  });

  it("says nothing if the user refuses at Google", async () => {
    script.reload = () => verification("failed", "oauth_access_denied", "You did not grant it");
    await start();
    await waitFor(() => expect(requests()).toHaveLength(2));
    await saysNothing();
  });

  it("passes on what else went wrong there", async () => {
    script.reload = () => verification("failed", "oauth_email_domain_not_allowed", "Clerk's words");
    await start();
    await sees("Clerk's words");
  });

  it("says that there is no connection, before the page opens", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    clerk.server.isOnline = false;
    await start();
    await sees(/could not be reached/);
    expect(h.browser).not.toHaveBeenCalled();
  });
});

describe("the website", () => {
  beforeEach(() => void (h.platform = "web"));

  it("asks Clerk to come back to its own page", async () => {
    const ask = vi
      .spyOn(clerk.clerk.client!.signIn, "authenticateWithRedirect")
      .mockResolvedValue(undefined);
    render(<SignInScreen />);
    await press("Continue with Apple");
    await waitFor(() =>
      expect(ask).toHaveBeenCalledWith({
        strategy: "oauth_apple",
        redirectUrl: `${window.location.origin}/sso-callback`,
        redirectUrlComplete: `${window.location.origin}/`,
      }),
    );
    expect(h.apple).not.toHaveBeenCalled();
  });

  it.each([true, false])("says that there is no connection (%s)", async (isKnown) => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(!isKnown);
    clerk.server.isOnline = false;
    render(<SignInScreen />);
    await press("Continue with Google");
    await sees(/could not be reached/);
  });

  /** As the page loads, Clerk has the sign-in as the provider left it. */
  async function comeBack(state: Record<string, unknown>) {
    script.signIn = () => state;
    await clerk.clerk.client!.signIn.create({
      strategy: "oauth_google",
      redirectUrl: "https://jiten.example.test/sso-callback",
    });
    render(<SsoCallbackScreen />);
  }

  it("makes the account at the first sign-in", async () => {
    await comeBack(verification("transferable", "external_account_not_found"));
    await opens("new account");
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("says that a second step is not possible here", async () => {
    await comeBack({ status: "needs_second_factor" });
    await sees(/asks for a second step/);
    await sees("Back to Sign In");
  });

  it("signs in to the account that is there", async () => {
    await comeBack(COMPLETE);
    await opens("old account");
  });

  it("goes back to the sign-in if the user refused", async () => {
    await comeBack(verification("failed", "oauth_access_denied"));
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/sign-in"));
  });

  it("says what went wrong, with a way back", async () => {
    await comeBack(verification("failed", "oauth_token_exchange_error", "Clerk's words"));
    await sees("Clerk's words");
    await press("Back to Sign In");
    expect(h.replace).toHaveBeenCalledWith("/sign-in");
  });

  it.each(["needs_first_factor", "needs_new_password"])(
    "says to use the password if Clerk wants to be sure whose the account is (%s)",
    async (status) => {
      await comeBack({ status, first_factor_verification: null });
      await sees(/already an account with this email address/);
      await sees("Back to Sign In");
    },
  );

  it("says so if there is no answer about the sign-in", async () => {
    h.isConfirmed = false;
    render(<SsoCallbackScreen />);
    await sees(/did not go through/);
    await press("Back to Sign In");
    expect(h.replace).toHaveBeenCalledExactlyOnceWith("/sign-in");
  });

  it("does not wait for good if Clerk does not load", async () => {
    h.signIn = () => undefined;
    render(<SsoCallbackScreen />);
    await sees(/has not loaded yet/);
    await sees("Back to Sign In");
  });

  it("goes to the sign-in if nobody asked for anything", async () => {
    render(<SsoCallbackScreen />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/sign-in"));
    expect(requests()).toEqual([]);
  });
});

it.each([
  [true, /we sent a code.*An account made with Apple or Google has none: go back/],
  [false, /we sent a code.*An account made with Apple or Google has none, and can only be opened/],
])(
  "tells who asks for a new password that an account may have none (%s)",
  async (hasSheet, hint) => {
    h.hasSheet = hasSheet;
    script.signIn = () => ({
      status: "needs_first_factor",
      supported_first_factors: [{ strategy: "oauth_apple" }],
    });
    render(<SignInScreen />);
    await press("Forgot password?");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ann@example.test" } });
    await press("Send code");
    await sees(hint);
  },
);
