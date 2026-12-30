// @vitest-environment jsdom

/** Clerk's check that whoever signs up on the website is no bot, by the real clerk-js in the real page. */
import React from "react";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage } from "./real-pages";
import { startClerk } from "./clerk-server";

const h = vi.hoisted(() => ({ signUp: undefined as any }));

import * as clerkExpo from "@clerk/clerk-expo";
import SignUpScreen from "@/app/sign-up";

/** Cloudflare's script, which shows itself only to those it is not sure of. */
let check: { place: string; options: Record<string, (value?: string) => void> } | undefined;

beforeEach(async () => {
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
    ({ path }) =>
      path.endsWith("sign_ups") ? { status: "missing_requirements" } : { verifications: {} },
    { hasBotCheck: true },
  );
  h.signUp = clerk.client!.signUp;
  vi.spyOn(clerkExpo, "useSignUp").mockImplementation(
    () => ({ isLoaded: true, signUp: h.signUp, setActive: async () => {} }) as any,
  );
});
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows in the form, and lets a person who does it sign up", async () => {
  await openPage(<SignUpScreen />);
  await act(async () => void fireEvent.click(screen.getByText("Sign Up")));
  await waitFor(() => expect(check).toBeDefined());
  const place = document.querySelector<HTMLElement>(check!.place)!;
  expect(check!.place).toBe("#clerk-captcha");
  expect(place.style.maxHeight).toBe("0px");
  // Cloudflare wants something of the person, so there has to be room for it.
  act(() => check!.options["before-interactive-callback"]());
  expect(place.style.minHeight).toBe("68px");
  await act(async () => check!.options.callback("token"));
  await screen.findByText(/We sent a verification code to/);
});
