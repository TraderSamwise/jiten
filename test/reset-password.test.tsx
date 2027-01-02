// @vitest-environment jsdom

/** The way from a forgotten password to being signed in, with the real clerk-js. */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  signIn: undefined as any,
  signUp: undefined as any,
  setActive: async (_: unknown) => {},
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
    Platform: { OS: "ios" },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/auth/ProviderButtons", () => ({ ProviderButtons: () => null }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress, disabled }: any) => (
    <button onClick={onPress} disabled={disabled}>
      {label}
    </button>
  ),
}));
vi.mock("@/lib/announce", () => ({ announce() {} }));
vi.mock("@/lib/navigation", () => ({ useSafeGoBack: () => () => {} }));
vi.mock("expo-router", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/auth", () => ({ withClerk: (Page: React.ComponentType) => Page }));
vi.mock("@clerk/clerk-expo", () => ({
  useSignIn: () => ({ isLoaded: true, signIn: h.signIn(), setActive: h.setActive }),
  useSignUp: () => ({ isLoaded: true, signUp: h.signUp(), setActive: h.setActive }),
}));

import SignInScreen from "@/app/sign-in";
import SignUpScreen from "@/app/sign-up";
import { forgetNothingElsewhere, isNothingElsewhere } from "@/lib/nothing-elsewhere";
import { startClerk, type Refusal } from "./clerk-server";

const RESET = { strategy: "reset_password_email_code", email_address_id: "ann" };
const PASSWORD = { strategy: "password" };
const APPLE = { strategy: "oauth_apple" };

/** What the server says to each step, by the end of its path. */
type Script = Record<string, () => Record<string, unknown>>;
const script: Script = {};
let clerk: Awaited<ReturnType<typeof startClerk>>;
const refuse = (status: number, code: string, long_message?: string, field?: string) => () => {
  throw {
    ...{ status, code, long_message },
    ...(field && { meta: { param_name: field } }),
  } satisfies Refusal;
};

beforeEach(async () => {
  await forgetNothingElsewhere("ann");
  Object.assign(script, {
    sign_ins: () => ({
      status: "needs_first_factor",
      supported_first_factors: [PASSWORD, RESET],
      first_factor_verification: null,
    }),
    prepare_first_factor: () => ({
      first_factor_verification: { status: "unverified", strategy: RESET.strategy },
    }),
    attempt_first_factor: () => ({ status: "needs_new_password" }),
    reset_password: () => ({ status: "complete", created_session_id: "session" }),
    prepare_second_factor: () => ({}),
    attempt_second_factor: () => ({ status: "complete", created_session_id: "session" }),
  });
  clerk = await startClerk(({ path }) => script[path.split("/").at(-1)!]());
  h.signIn = () => clerk.clerk.client!.signIn;
  h.signUp = () => clerk.clerk.client!.signUp;
  h.setActive = vi.fn(async () => {});
  render(<SignInScreen />);
  click("Forgot password?");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const click = (label: string) => fireEvent.click(screen.getByText(label));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sees = (text: string | RegExp) => screen.findByText(text);
const requests = () => clerk.server.requests;

async function askForCode(email = "ann@example.test") {
  type("Email", email);
  click("Send code");
  await sees(
    `If there is an account with a password for ${email}, we sent a code to that address.`,
  );
}
async function enterCode(code = "123456") {
  type("Verification code", code);
  click("Continue");
}

it("signs in with a new password", async () => {
  await askForCode();
  await enterCode();
  await sees(/Choose a new password/);
  type("New password", "correct horse");
  click("Save and Sign In");
  await waitFor(() => expect(h.setActive).toHaveBeenCalledWith({ session: "session" }));
  expect(requests()).toMatchObject([
    ["POST /client/sign_ins", { identifier: "ann@example.test" }],
    [
      "POST /client/sign_ins/sign_ins_1/prepare_first_factor",
      { strategy: RESET.strategy, email_address_id: "ann" },
    ],
    [
      "POST /client/sign_ins/sign_ins_1/attempt_first_factor",
      { strategy: RESET.strategy, code: "123456" },
    ],
    [
      "POST /client/sign_ins/sign_ins_1/reset_password",
      { password: "correct horse", sign_out_of_other_sessions: "true" },
    ],
  ]);
});

it.each(["needs_second_factor", "needs_client_trust"])(
  "goes on to the second code if Clerk says %s",
  async (status) => {
    script.reset_password = () => ({ status });
    await askForCode();
    await enterCode();
    await sees(/Choose a new password/);
    type("New password", "correct horse");
    click("Save and Sign In");
    await sees(/We sent a verification code to/);
    type("Verification code", "654321");
    click("Verify");
    await waitFor(() => expect(h.setActive).toHaveBeenCalledWith({ session: "session" }));
  },
);

it.each([
  ["with no account", () => (script.sign_ins = refuse(422, "form_identifier_not_found"))],
  [
    "of an account without a password",
    () =>
      (script.sign_ins = () => ({
        status: "needs_first_factor",
        supported_first_factors: [APPLE],
      })),
  ],
  [
    "of an account that Clerk refuses a code for",
    () => (script.prepare_first_factor = refuse(400, "no_password_set")),
  ],
])("does not tell of an address %s", async (_, given) => {
  given();
  await askForCode();
  await enterCode();
  await sees(/That code is not right/);
  click("Resend code");
  await waitFor(() => expect(screen.queryByText(/That code is not right/)).toBeNull());
  await screen.findByText("Continue");
  await enterCode();
  await sees(/That code is not right/);
  expect(requests().filter(([path]) => path.endsWith("attempt_first_factor"))).toEqual([]);
});

it.each([
  ["form_code_incorrect", 422, /That code is not right/],
  ["verification_expired", 400, /That code has expired/],
  ["verification_failed", 400, /too many wrong codes/],
  ["too_many_requests", 429, /too many tries/],
])("says what is wrong with a code, and takes a new one: %s", async (code, status, sentence) => {
  script.attempt_first_factor = refuse(status, code, "Clerk's words");
  await askForCode();
  await enterCode();
  await sees(sentence);
  script.attempt_first_factor = () => ({ status: "needs_new_password" });
  click("Resend code");
  await waitFor(() => expect(screen.queryByText(sentence)).toBeNull());
  await screen.findByText("Continue");
  await enterCode("222222");
  await sees(/Choose a new password/);
});

it("leaves the last code good if Clerk does not send another", async () => {
  await askForCode();
  script.prepare_first_factor = refuse(429, "verification_code_too_many_requests");
  click("Resend code");
  await sees(/too many tries/);
  await enterCode();
  await sees(/Choose a new password/);
  // Of the sign-in that the code was sent for.
  expect(requests().at(-1)![0]).toBe("POST /client/sign_ins/sign_ins_1/attempt_first_factor");
});

it("asks for a code before it says that one is wrong", async () => {
  script.sign_ins = refuse(422, "form_identifier_not_found");
  await askForCode();
  await enterCode(" ");
  await sees("Please enter the code.");
});

it("passes on why Clerk refuses the new password, and takes another", async () => {
  const reset = script.reset_password;
  script.reset_password = refuse(422, "form_password_pwned", "Found in an online data breach.");
  await askForCode();
  await enterCode();
  await sees(/Choose a new password/);
  type("New password", "password");
  click("Save and Sign In");
  await sees("Found in an online data breach.");
  script.reset_password = reset;
  type("New password", "correct horse");
  click("Save and Sign In");
  await waitFor(() => expect(h.setActive).toHaveBeenCalled());
});

it("asks for an address before it asks Clerk", async () => {
  type("Email", " ");
  click("Send code");
  await sees("Please enter your email address.");
  expect(requests()).toEqual([]);
});

// Clerk fails then if it takes the device to be online, and else ends without an error.
it.each([true, false])("says that there is no connection, at every step (%s)", async (isKnown) => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(!isKnown);
  const loses = async (button: string) => {
    clerk.server.isOnline = false;
    click(button);
    await sees(/could not be reached/);
    clerk.server.isOnline = true;
  };
  type("Email", "ann@example.test");
  await loses("Send code");
  await askForCode();
  await loses("Resend code");
  type("Verification code", "123456");
  await loses("Continue");
  await enterCode();
  await sees(/Choose a new password/);
  type("New password", "correct horse");
  await loses("Save and Sign In");
  expect(h.setActive).not.toHaveBeenCalled();

  script.reset_password = () => ({ status: "needs_second_factor" });
  click("Save and Sign In");
  await sees(/We sent a verification code to/);
  await loses("Resend code");
  await loses("Verify");
  const finish = script.attempt_second_factor;
  script.attempt_second_factor = () => ({ status: "needs_second_factor" });
  click("Verify");
  await sees(/Your code was right, but/);
  script.attempt_second_factor = finish;
  click("Verify");
  await waitFor(() => expect(h.setActive).toHaveBeenCalled());
});

it("says that the password is set if only the sign-in fails", async () => {
  script.reset_password = () => ({ status: "needs_second_factor" });
  const send = script.prepare_second_factor;
  script.prepare_second_factor = refuse(429, "too_many_requests");
  click("Back to Sign In");
  type("Password", "wrong horse");
  click("Forgot password?");
  await askForCode();
  await enterCode();
  await sees(/Choose a new password/);
  type("New password", "correct horse");
  click("Save and Sign In");
  await sees(/Your new password is set, but you are not signed in yet.*too many tries/);
  script.prepare_second_factor = send;
  expect(screen.getByLabelText<HTMLInputElement>("Password").value).toBe("");
  script.sign_ins = () => ({ status: "needs_identifier" });
  type("Password", "correct horse");
  click("Sign In");
  await sees("Sign in failed");
  script.sign_ins = () => ({ status: "complete", created_session_id: "session" });
  click("Sign In");
  await waitFor(() => expect(h.setActive).toHaveBeenCalled());
});

it("says so for a sign-up too", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  cleanup();
  render(<SignUpScreen />);
  clerk.server.isOnline = false;
  click("Sign Up");
  await sees(/could not be reached/);
  clerk.server.isOnline = true;
  script.sign_ups = () => {
    clerk.server.isOnline = false; // Lost before the code is asked for.
    return { status: "missing_requirements" };
  };
  click("Sign Up");
  await waitFor(() => expect(requests()).toHaveLength(1));
  await sees(/could not be reached/);
  clerk.server.isOnline = true;
  script.sign_ups = () => ({ status: "missing_requirements" });
  script.prepare_verification = () => ({});
  script.attempt_verification = () => ({
    ...{ status: "complete", created_session_id: "session", created_user_id: "ann" },
  });
  click("Sign Up");
  await sees(/We sent a verification code to/);
  clerk.server.isOnline = false;
  click("Resend code");
  await sees(/could not be reached/);
  click("Verify Email");
  await sees(/could not be reached/);
  clerk.server.isOnline = true;
  const finish = script.attempt_verification;
  script.attempt_verification = () => ({ status: "missing_requirements" });
  click("Verify Email");
  await sees(/Your code was right, but/);
  script.attempt_verification = finish;
  click("Verify Email");
  await waitFor(() => expect(h.setActive).toHaveBeenCalledWith({ session: "session" }));
});

it("says so for a sign-in with a password too", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  click("Back to Sign In");
  clerk.server.isOnline = false;
  click("Sign In");
  await sees(/could not be reached/);
});

const INVALID = "form_param_format_invalid";
const NOT_VALID = "That email address is not valid. Please check how it is written.";

describe("what Clerk says in words that are not for a person", () => {
  const openSignIn = () => click("Back to Sign In");
  const openSignUp = () => {
    cleanup();
    render(<SignUpScreen />);
  };

  it.each<[string, () => void, string, string, () => never, string | RegExp]>([
    [
      "an address that is none",
      openSignIn,
      "Sign In",
      "sign_ins",
      refuse(422, INVALID, "Identifier is invalid.", "identifier"),
      NOT_VALID,
    ],
    [
      "the same for a new account",
      openSignUp,
      "Sign Up",
      "sign_ups",
      refuse(422, INVALID, "email_address must be a valid email address.", "email_address"),
      NOT_VALID,
    ],
    [
      "no address",
      openSignIn,
      "Sign In",
      "sign_ins",
      refuse(422, "form_param_nil", "Enter identifier.", "identifier"),
      "Please enter your email address.",
    ],
    [
      "no password",
      openSignIn,
      "Sign In",
      "sign_ins",
      refuse(
        422,
        "form_conditional_param_missing",
        "`password` is required when `strategy` is `password`.",
        "password",
      ),
      "Please enter your password.",
    ],
    [
      "an account without a password",
      openSignIn,
      "Sign In",
      "sign_ins",
      refuse(
        400,
        "strategy_for_user_invalid",
        "The verification strategy is not valid for this account",
      ),
      /cannot sign in with a password/,
    ],
    [
      "a wrong password",
      openSignIn,
      "Sign In",
      "sign_ins",
      refuse(
        422,
        "form_password_incorrect",
        "Password is incorrect. Try again, or use another method.",
      ),
      /password is not right.*Forgot password/,
    ],
    [
      "an address without an account",
      openSignIn,
      "Sign In",
      "sign_ins",
      refuse(422, "form_identifier_not_found", "Couldn't find your account."),
      /no account with this email address/,
    ],
    [
      "a check for bots that failed",
      openSignUp,
      "Sign Up",
      "sign_ups",
      refuse(400, "captcha_invalid", "The CAPTCHA token is invalid"),
      /not a robot did not work/,
    ],
    [
      "too many new accounts",
      openSignUp,
      "Sign Up",
      "sign_ups",
      refuse(429, "signup_rate_limit_exceeded", "Sign up rate limit exceeded"),
      /too many tries/,
    ],
  ])("%s", async (_, open, button, path, answer, sentence) => {
    open();
    script[path] = answer;
    type("Email", "ann@example");
    click(button);
    await sees(sentence);
  });

  it("an address that is none, if the field is not named", async () => {
    openSignIn();
    script.sign_ins = refuse(422, INVALID, "Identifier is invalid.");
    click("Sign In");
    await sees(NOT_VALID);
  });

  it("a check for bots that clerk-js itself could not make", async () => {
    openSignUp();
    const failed = Object.assign(new Error("Captcha failed"), { code: "captcha_unavailable" });
    vi.spyOn(clerk.clerk.client!.signUp, "create").mockRejectedValue(failed);
    click("Sign Up");
    await sees(/not a robot did not work/);
  });

  it("a second factor that the page does not have, after a password that was right", async () => {
    openSignIn();
    script.sign_ins = () => ({ status: "needs_second_factor" });
    script.prepare_second_factor = refuse(400, "strategy_for_user_invalid");
    click("Sign In");
    await sees(/Your password was right, but/);
  });

  it("an address that is none, for a forgotten password", async () => {
    script.sign_ins = refuse(422, INVALID, "Identifier is invalid.", "identifier");
    type("Email", "ann@example");
    click("Send code");
    await sees(NOT_VALID);
  });

  it("leaves what can be read as it is", async () => {
    openSignIn();
    const words = "Your account is locked. Please try again in 1 hour.";
    script.sign_ins = refuse(422, "user_locked", words);
    click("Sign In");
    await sees(words);
  });
});

it("takes an address and a code with a space behind it, as a phone's keyboard leaves one", async () => {
  click("Back to Sign In");
  type("Email", "ann@example.test ");
  click("Sign In");
  await waitFor(() => expect(requests()).toHaveLength(1));
  script.sign_ups = () => ({ status: "missing_requirements" });
  script.prepare_verification = () => ({});
  cleanup();
  render(<SignUpScreen />);
  type("Email", "ann@example.test ");
  click("Sign Up");
  await sees(/We sent a verification code to/);
  expect(requests().slice(0, 2)).toMatchObject([
    ["POST /client/sign_ins", { identifier: "ann@example.test" }],
    ["POST /client/sign_ups", { email_address: "ann@example.test" }],
  ]);
  script.attempt_verification = () => ({
    ...{ status: "complete", created_session_id: "session", created_user_id: "ann" },
  });
  expect(await isNothingElsewhere("ann")).toBe(false);
  type("Verification code", "123456 ");
  click("Verify Email");
  await waitFor(() => expect(h.setActive).toHaveBeenCalled());
  expect(requests().at(-1)![1]).toMatchObject({ code: "123456" });
  // Nothing of a new account can be elsewhere, which a sync without a connection has to know.
  expect(await isNothingElsewhere("ann")).toBe(true);
});

it("has one way back from the mailed code, to the password", async () => {
  click("Back to Sign In");
  script.sign_ins = () => ({ status: "needs_client_trust" });
  click("Sign In");
  await sees(/We sent a verification code to/);
  script.attempt_second_factor = refuse(404, "resource_not_found", "No sign in was found");
  type("Verification code", "123456 ");
  click("Verify");
  await sees(/taken too long.*go back/);
  expect(requests().at(-1)![1]).toMatchObject({ code: "123456" });
  expect(screen.queryByText("Back")).toBeNull();
  click("Back to Sign In");
  await sees("Forgot password?");
  expect(screen.getAllByText("Back")).toHaveLength(1);
  expect(screen.queryByText(/taken too long/)).toBeNull();
});
