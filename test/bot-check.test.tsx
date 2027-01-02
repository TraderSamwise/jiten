// @vitest-environment jsdom

/** Clerk's check that whoever signs up on the website is no bot, by the real clerk-js in the real page. */
import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage } from "./real-pages";
import { startClerk } from "./clerk-server";

const h = vi.hoisted(() => ({ signIn: undefined as any, signUp: undefined as any }));

import * as clerkExpo from "@clerk/clerk-expo";
import * as auth from "@/lib/auth";
import SignUpScreen from "@/app/sign-up";
import SsoCallbackScreen from "@/app/sso-callback";

/** Cloudflare's script, which shows itself only to those it is not sure of. */
let check: { place: string; options: Record<string, (value?: string) => void> } | undefined;

beforeEach(async () => {
  // As on the website, Clerk looks after its session in the background for ever, and has nothing to
  // stop that. These go with the test, and with them what it still waits for.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  await openDatabases();
  check = undefined;
  vi.stubGlobal("turnstile", {
    render: (place: string, options: NonNullable<typeof check>["options"]) => {
      check = { place, options };
      return "widget";
    },
    remove() {},
    reset() {},
  });
  const { clerk } = await startClerk(
    ({ path }) => {
      if (path.endsWith("sign_ins"))
        return {
          status: "needs_identifier",
          first_factor_verification: { status: "transferable" },
        };
      return path.endsWith("sign_ups") ? { status: "missing_requirements" } : { verifications: {} };
    },
    { hasBotCheck: true },
  );
  h.signUp = clerk.client!.signUp;
  h.signIn = clerk.client!.signIn;
  vi.spyOn(auth, "useAuth").mockReturnValue({ ...auth.useAuth(), isSignedIn: false });
  vi.spyOn(clerkExpo, "useSignIn").mockImplementation(
    () => ({ isLoaded: true, signIn: h.signIn, setActive: async () => {} }) as any,
  );
  vi.spyOn(clerkExpo, "useSignUp").mockImplementation(
    () => ({ isLoaded: true, signUp: h.signUp, setActive: async () => {} }) as any,
  );
});
afterEach(() => {
  closePage();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows in the form, and lets a person who does it sign up", async () => {
  await openPage(<SignUpScreen />);
  await act(async () => void fireEvent.click(screen.getByText("Sign Up")));
  await passTheCheck();
  await screen.findByLabelText("Verification code");
});

it("shows too on the way back from Apple or Google, for who has no account yet", async () => {
  await h.signIn.create({ strategy: "oauth_google", redirectUrl: "https://jiten.example.test/" });
  await openPage(<SsoCallbackScreen />);
  await passTheCheck();
  // This server then still wants an address, but it did get the sign-up.
  await screen.findAllByText(/Please sign up with your email address/);
});

async function passTheCheck() {
  await waitFor(() => expect(check).toBeDefined());
  const place = document.querySelector<HTMLElement>(check!.place)!;
  expect(check!.place).toBe("#clerk-captcha");
  expect(place.style.maxHeight).toBe("0px");
  // Cloudflare wants something of the person, so there has to be room for it.
  act(() => check!.options["before-interactive-callback"]());
  expect(place.style.minHeight).toBe("68px");
  await act(async () => check!.options.callback("token"));
}
