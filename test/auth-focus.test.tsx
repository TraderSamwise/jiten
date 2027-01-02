// @vitest-environment jsdom

/** The real sign-in and sign-up pages for who goes by the keyboard or a screen reader. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle } from "./real-pages";

const WRONG = { errors: [{ code: "user_locked", longMessage: "Your account is locked." }] };
const clerk = {
  refusal: null as unknown,
  refused: "",
  isLoaded: true,
  requests: [] as string[],
  answer: null as Promise<void> | null,
};
/** Clerk's `signIn` and `signUp` in one. Every answer makes their parts anew. */
const resource: Record<string, unknown> = {
  status: "needs_second_factor",
  firstFactorVerification: {},
  supportedFirstFactors: [{ strategy: "reset_password_email_code", emailAddressId: "ann" }],
};
for (const request of [
  ...["create", "resetPassword", "prepareFirstFactor", "attemptFirstFactor"],
  ...["prepareSecondFactor", "attemptSecondFactor", "prepareEmailAddressVerification"],
])
  resource[request] = async () => {
    clerk.requests.push(request);
    // So the page shows that it waits, and the button is disabled.
    await new Promise((done) => setTimeout(done, 5));
    if (request === "prepareSecondFactor") await clerk.answer;
    if (clerk.refusal || request === clerk.refused) throw clerk.refusal ?? WRONG;
    return { ...resource, firstFactorVerification: {} };
  };
// After that of ./real-pages, in which Clerk has nothing to sign in with.
vi.doMock("@clerk/clerk-expo", () => {
  const useForm = () => ({ isLoaded: clerk.isLoaded, signIn: resource, signUp: resource });
  return { useSignIn: useForm, useSignUp: useForm };
});

const button = (name: string) => screen.getByRole("button", { name });
const field = (name: string) => screen.getByLabelText(name);
const focused = () => {
  const element = document.activeElement!;
  return element === document.body ? null : (element.ariaLabel ?? element.textContent);
};
const told = vi.fn();
/** What a browser does and jsdom does not: a button that is disabled loses the focus. */
const likeABrowser = new MutationObserver((changes) => {
  for (const { target, addedNodes } of changes) {
    if (target === document.activeElement && (target as HTMLButtonElement).disabled)
      (target as HTMLButtonElement).blur();
    if ((target as Element).ariaLive) addedNodes.forEach((line) => told(line.textContent));
  }
});

async function press(name: string) {
  button(name).focus();
  fireEvent.click(button(name));
  await settle(40);
}
async function enter(name: string) {
  field(name).focus();
  fireEvent.keyDown(field(name), { key: "Enter" });
  await settle(40);
}
async function open(page: "sign-in" | "sign-up") {
  const { default: Page } = await (page === "sign-in"
    ? import("@/app/sign-in")
    : import("@/app/sign-up"));
  await openPage(<Page />, {});
  likeABrowser.observe(document.body, { subtree: true, childList: true, attributes: true });
}

beforeEach(async () => {
  await openDatabases();
  Object.assign(clerk, { refusal: null, refused: "", isLoaded: true, requests: [], answer: null });
  told.mockClear();
});
afterEach(() => {
  likeABrowser.disconnect();
  closePage();
});

describe("after an error", () => {
  it.each([
    ["sign-in", "Sign In"],
    ["sign-up", "Sign Up"],
  ] as const)("the focus is where it was (%s)", async (page, submit) => {
    await open(page);
    expect(focused()).toBe(null);
    clerk.refusal = WRONG;
    await press(submit);
    expect(told.mock.calls).toEqual([["Your account is locked."]]);
    expect(focused()).toBe(submit);
    const letGo = vi.fn();
    field("Password").addEventListener("blur", letGo);
    await enter("Password");
    expect(letGo).not.toHaveBeenCalled();
    expect(told).toHaveBeenCalledTimes(2);
    expect(focused()).toBe("Password");
  });

  it.each([
    ["sign-in", "Sign In"],
    ["sign-up", "Sign Up"],
  ] as const)("the same one is told at each try (%s)", async (page, submit) => {
    clerk.isLoaded = false;
    await open(page);
    await press(submit);
    await press(submit);
    expect(told.mock.calls.flat()).toEqual(Array(2).fill(expect.stringMatching(/not loaded yet/)));
  });

  it("leaves the focus to who has moved on meanwhile", async () => {
    await open("sign-in");
    clerk.refusal = WRONG;
    button("Sign In").focus();
    fireEvent.click(button("Sign In"));
    field("Email").focus();
    await settle(40);
    expect(told).toHaveBeenLastCalledWith("Your account is locked.");
    expect(focused()).toBe("Email");
  });
});

describe("the next step has the focus in its field", () => {
  it.each([
    ["sign-in", "Sign In", "Back to Sign In"],
    ["sign-up", "Sign Up", "Use a different email"],
  ] as const)("%s", async (page, submit, back) => {
    await open(page);
    await press(submit);
    expect(focused()).toBe("Verification code");
    await press(back);
    expect(focused()).toBe("Email");
    await enter("Password");
    expect(focused()).toBe("Verification code");
  });

  it("a forgotten password", async () => {
    await open("sign-in");
    await press("Forgot password?");
    expect(focused()).toBe("Email");
    fireEvent.change(field("Email"), { target: { value: "ann@example.test" } });
    await enter("Email");
    expect(focused()).toBe("Verification code");
    await enter("Verification code");
    expect(told).toHaveBeenLastCalledWith("Please enter the code.");
    expect(focused()).toBe("Verification code");
    fireEvent.change(field("Verification code"), { target: { value: "123456" } });
    await press("Continue");
    expect(focused()).toBe("New password");
    expect(field("New password").getAttribute("autocomplete")).toBe("new-password");
    // It does not come by the first step, where a phone would show its keyboard for nothing.
    const passed: unknown[] = [];
    const note = () => passed.push(focused());
    document.addEventListener("focusin", note);
    await enter("New password");
    document.removeEventListener("focusin", note);
    expect(passed).toEqual(["Verification code"]);
  });

  it("the new password is set, but the sign-in fails", async () => {
    await open("sign-in");
    await press("Forgot password?");
    fireEvent.change(field("Email"), { target: { value: "ann@example.test" } });
    await enter("Email");
    fireEvent.change(field("Verification code"), { target: { value: "123456" } });
    await enter("Verification code");
    clerk.refused = "prepareSecondFactor";
    await enter("New password");
    expect(told).toHaveBeenLastCalledWith(expect.stringMatching(/^Your new password is set, but/));
    expect(focused()).toBe("Password");
  });
});

it("a second Enter sends nothing while the first is under way", async () => {
  await open("sign-in");
  const enterTwice = async (name: string) => {
    clerk.requests = [];
    fireEvent.keyDown(field(name), { key: "Enter" });
    await enter(name);
    return clerk.requests;
  };
  expect(await enterTwice("Password")).toEqual(["create", "prepareSecondFactor"]);
  // And it can be sent again once there is an answer.
  clerk.refusal = WRONG;
  expect(await enterTwice("Verification code")).toEqual(["attemptSecondFactor"]);
  expect(await enterTwice("Verification code")).toEqual(["attemptSecondFactor"]);
});

it("a new password is sent once, also while the sign-in after it is under way", async () => {
  await open("sign-in");
  await press("Forgot password?");
  fireEvent.change(field("Email"), { target: { value: "ann@example.test" } });
  await enter("Email");
  fireEvent.change(field("Verification code"), { target: { value: "123456" } });
  await enter("Verification code");
  let answer = () => {};
  clerk.answer = new Promise((done) => (answer = done));
  clerk.requests = [];
  await enter("New password");
  await enter("New password");
  expect(clerk.requests).toEqual(["resetPassword", "prepareSecondFactor"]);
  answer();
  await settle(40);
  expect(focused()).toBe("Verification code");
});

it("a held Enter submits once", async () => {
  await open("sign-in");
  await enter("Password");
  const sent = [...clerk.requests];
  // The key is still down as the next step comes up.
  fireEvent.keyDown(field("Verification code"), { key: "Enter", repeat: true });
  await settle(40);
  expect(clerk.requests).toEqual(sent);
  fireEvent.keyDown(field("Verification code"), { key: "Enter" });
  await settle(40);
  expect(clerk.requests).toEqual([...sent, "attemptSecondFactor"]);
});

it("the sign-up says at each step that Clerk has not loaded, and forgets it on the way back", async () => {
  await open("sign-up");
  await press("Sign Up");
  clerk.isLoaded = false;
  for (const name of ["Verify Email", "Resend code"]) {
    fireEvent.change(field("Verification code"), { target: { value: name.slice(0, 1) } });
    told.mockClear();
    await press(name);
    expect(told.mock.calls).toEqual([[expect.stringMatching(/not loaded yet/)]]);
  }
  await press("Use a different email");
  expect(screen.getByRole("heading").parentElement!.textContent).not.toMatch(/not loaded yet/);
});

describe("another code", () => {
  it.each(["sign-in", "sign-up"] as const)("is told, each time (%s)", async (page) => {
    await open(page);
    await press(page === "sign-in" ? "Sign In" : "Sign Up");
    expect(told).toHaveBeenLastCalledWith(expect.stringMatching(/^We sent a verification code to/));
    for (const time of [2, 3]) {
      fireEvent.change(field("Verification code"), { target: { value: "1" } });
      await press("Resend code");
      expect((field("Verification code") as HTMLInputElement).value).toBe("");
      expect(told).toHaveBeenCalledTimes(time);
      expect(told).toHaveBeenLastCalledWith(expect.stringMatching(/^We sent a new code to/));
      expect(focused()).toBe("Resend code");
    }
    // With another email it is the first one again.
    await press(page === "sign-in" ? "Back to Sign In" : "Use a different email");
    await enter("Password");
    expect(told).toHaveBeenLastCalledWith(expect.stringMatching(/^We sent a verification code to/));
  });

  it("is told for a forgotten password", async () => {
    await open("sign-in");
    await press("Forgot password?");
    fireEvent.change(field("Email"), { target: { value: "ann@example.test" } });
    await enter("Email");
    expect(told).toHaveBeenLastCalledWith(expect.stringMatching(/we sent a code to/));
    await press("Resend code");
    expect(told).toHaveBeenLastCalledWith(expect.stringMatching(/we sent a new code to/));
    await press("Use a different email");
    await enter("Email");
    expect(told).toHaveBeenLastCalledWith(expect.stringMatching(/we sent a code to/));
  });
});

it("a browser knows what belongs into each field", async () => {
  const kinds = () =>
    [...document.querySelectorAll("input")].map((each) => each.getAttribute("autocomplete"));
  await open("sign-in");
  expect(kinds()).toEqual(["username", "current-password"]);
  await press("Sign In");
  expect(kinds()).toEqual(["one-time-code"]);
  closePage();
  await open("sign-up");
  expect(kinds()).toEqual(["email", "new-password"]);
});

it.each(["sign-in", "sign-up"] as const)("%s scrolls, and has a heading", async (page) => {
  await open(page);
  const heading = screen.getByRole("heading");
  let around = heading.parentElement;
  while (around && getComputedStyle(around).overflowY !== "auto") around = around.parentElement;
  expect(around?.contains(screen.getByText("Support"))).toBe(true);
});
