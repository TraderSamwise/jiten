// @vitest-environment jsdom

/** The public pages: that they open without the app, say what is true, and are linked. */
import React from "react";
import { existsSync, readFileSync } from "fs";
import path from "path";
import { getConfig } from "expo/config";
import { getTransformedRoutes } from "@vercel/routing-utils";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Before anything of react-native, which it replaces.
import { closePage, openDatabases, openPage } from "./real-pages";

const alert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/confirm", () => ({ alert, confirm: async () => false }));

import { Linking } from "react-native";
import SettingsScreen from "@/app/(tabs)/settings";
import SignInScreen from "@/app/sign-in";
import SignUpScreen from "@/app/sign-up";
import { CLOUD_APPEND_TABLES, LOCAL_APPEND_TABLES, MUTABLE_TABLES } from "@/db/sync-helpers";
import { CREDITS } from "@/lib/credits";
import { MAX_REPORTS_A_DAY } from "@/lib/sentry";
import vercel from "@/vercel.json";

const ROOT = path.resolve(__dirname, "..");
const { routes } = getTransformedRoutes({ rewrites: vercel.rewrites });

/** The file in `public/` that the website answers an address with, or null for the app itself. */
function served(address: string): string | null {
  if (existsSync(path.join(ROOT, "public", address))) return address;
  for (const route of routes ?? []) {
    const match = "src" in route && new RegExp(route.src!).exec(address);
    if (match) {
      const file = route.dest!.replace("$1", match[1]);
      return existsSync(path.join(ROOT, "public", file)) ? file : null;
    }
  }
  return null;
}
const read = (address: string) => {
  const html = readFileSync(path.join(ROOT, "public", served(address)!), "utf8");
  return new DOMParser().parseFromString(html, "text/html");
};

const PAGES = ["/privacy", "/support", "/delete-account"];
describe.each(PAGES)("%s", (address) => {
  it("is a page of its own, that needs no script and nobody else's server", () => {
    const page = read(address);
    expect(page.querySelector("h1")).not.toBeNull();
    expect(page.querySelectorAll("script, iframe, img, form, input, button")).toHaveLength(0);
    for (const link of page.querySelectorAll("link"))
      expect(served(link.getAttribute("href")!)).toBe("/page.css");
  });

  it("gives the address of support, and links to the other pages", () => {
    const links = [...read(address).querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links).toContain("mailto:support@jiten.tokyo");
    for (const other of PAGES) if (other !== address) expect(links).toContain(other);
  });
});

it("leaves every other address to the app", () => {
  expect(served("/privacy/")).toBe("/privacy.html");
  for (const address of ["/", "/dictionary", "/privacy/x", "/privacyx", "/delete-accounts"])
    expect(served(address)).toBe(address === "/" ? "/" : null);
});

it("no address of the website opens the app on a phone", () => {
  const { ios, android } = getConfig(ROOT, { skipSDKVersionRequirement: true }).exp;
  expect(ios!.associatedDomains).toBeUndefined();
  expect(JSON.stringify(android!.intentFilters ?? [])).not.toMatch(/https?"/);
});

/** What the cloud has of an account, by table, in words that the pages use. */
const COPIED: Record<string, string> = {
  lists: "your lists with their study settings",
  list_entries: "your lists",
  built_in_lists: "your place in the built-in lists and their study settings",
  srs_cards: "your flashcards with their progress",
  practice_sessions: "a summary of each practice session",
  confusion_pairs: "the words you mix up",
  course_progress: "your course progress",
  user_kanji_notes: "kanji notes",
  books: "the books and articles you saved to your library",
  furigana_pins: "the readings you corrected",
};
const textOf = (address: string) => read(address).body.textContent.replace(/\s+/g, " ");

describe("how to delete an account", () => {
  const text = textOf("/delete-account");

  it("names all that the cloud has", () => {
    const [, deleted] = /What is deleted(.*)What stays/.exec(text) ?? [];
    for (const part of Object.values(COPIED)) expect(deleted).toContain(part);
  });

  it("calls the buttons what the app calls them", () => {
    const BUTTONS = {
      "app/(tabs)/settings.tsx": ["Sync Now", "Export Data", "Delete Account", "Delete Data"],
      "app/sign-in.tsx": ["Forgot password?"],
    };
    for (const [file, labels] of Object.entries(BUTTONS))
      for (const label of labels) {
        expect(text).toContain(`tap ${label}`);
        expect(readFileSync(path.join(ROOT, file), "utf8")).toContain(`"${label}"`);
      }
    expect(text.match(/\btap\b/g)).toHaveLength(Object.values(BUTTONS).flat().length);
  });

  it("says of what goes later and what stays the same as the policy", () => {
    const policy = textOf("/privacy");
    for (const said of [
      "Once the account is gone, our server also deletes the cloud database itself. The counts of requests go within days. Our services delete their logs, error reports and backups after some time.",
      "our settings, except the permission for AI, and the files you exported",
      "on your other devices, until you remove the app or clear the data of the website there",
    ])
      for (const page of [text, policy]) expect(page).toContain(said);
  });
});

describe("the policy", () => {
  const text = textOf("/privacy");
  const ios = getConfig(ROOT, { skipSDKVersionRequirement: true }).exp.ios!;

  it("names every service that gets data", () => {
    const services = "Clerk Turso Vercel OpenAI GitHub Cloudflare Sentry Expo Aozora Apple Google";
    for (const name of services.split(" ")) expect(text).toContain(name);
  });

  /** What the iPhone app declares to Apple. Another kind needs its place in both. */
  it("says all that the app declares to Apple", () => {
    const LINKED = {
      EmailAddress: "Clerk keeps your email address",
      Name: "from Google also your name",
      UserID: "the id of your account",
      CoarseLocation: "the city and country",
      OtherUserContent: "the books and articles you saved to your library, with their text",
      ProductInteraction: "a summary of each practice session",
      OtherUsageData: "our server counts the requests of your account",
      OtherDataTypes: "the kind of device and the browser",
    };
    const UNLINKED = {
      DeviceID: "a random number that stands for this installation",
      CrashData: "it can also send the text of that error",
      OtherDiagnosticData: "Reports of errors, if they are switched on in the version you use",
    };
    const declared = (types: object, linked: boolean) =>
      Object.keys(types).map((type) => ({
        NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${type}`,
        NSPrivacyCollectedDataTypeLinked: linked,
        NSPrivacyCollectedDataTypeTracking: false,
        NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
      }));
    expect(ios.privacyManifests).toEqual({
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyCollectedDataTypes: [...declared(LINKED, true), ...declared(UNLINKED, false)],
    });
    for (const said of Object.values({ ...LINKED, ...UNLINKED })) expect(text).toContain(said);
  });

  /** Apple refuses an upload without the text, as expo-file-system could read photos. */
  it("says of photos what the app tells iOS", () => {
    expect(text).toContain("It does not ask for your location, contacts, camera or photos");
    const told = ios.infoPlist?.NSPhotoLibraryUsageDescription;
    expect(told).toContain("Jiten does not use your photos.");
    expect(readFileSync(path.join(ROOT, "ios/jiten/Info.plist"), "utf8")).toContain(told);
  });

  /** What is in a report is held by lib/sentry.test.ts. */
  it("says what an error report has, and what not", () => {
    expect(text).toContain("search for or open is not in them, and neither is your account");
    expect(text).toContain("A device sends about ten a day at most");
    expect(MAX_REPORTS_A_DAY).toBe(10);
  });

  /** A table that starts or stops to sync has to be told in the policy, and then here. */
  it("says what the cloud has a copy of, and what it has not", () => {
    const NOT_COPIED: Record<string, string> = {
      review_logs: "single reviews",
      practice_events: "answers",
      confusion_events: "answers",
      game_scores: "game scores",
      review_marks: "words marked for review",
    };
    const sent = [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES].map(({ name }) => name);
    expect(Object.keys(COPIED).sort()).toEqual([...sent].sort());
    for (const { name } of LOCAL_APPEND_TABLES)
      expect(Object.keys({ ...COPIED, ...NOT_COPIED })).toContain(name);
    const [, copied, notCopied] =
      /keeps a copy of:(.*)It has no copy of(.*)An account from/.exec(text) ?? [];
    for (const part of Object.values(COPIED)) expect(copied).toContain(part);
    for (const part of Object.values(NOT_COPIED)) expect(notCopied).toContain(part);
  });
});

describe("in the app", () => {
  const openURL = vi.spyOn(Linking, "openURL");
  beforeEach(async () => {
    await openDatabases();
    openURL.mockReset().mockResolvedValue(undefined);
  });
  afterEach(closePage);
  const press = (link: HTMLElement) => act(async () => void fireEvent.click(link));

  it.each([
    ["Settings", <SettingsScreen key="" />],
    ["the sign-in page", <SignInScreen key="" />],
    ["the sign-up page", <SignUpScreen key="" />],
  ])("%s links to both", async (_, page) => {
    await openPage(page);
    await press(screen.getByRole("link", { name: "Privacy policy" }));
    await press(screen.getByRole("link", { name: "Support" }));
    expect(openURL.mock.calls).toEqual([
      ["https://jiten.tokyo/privacy"],
      ["https://jiten.tokyo/support"],
    ]);
  });

  it("the address is told if the browser does not open", async () => {
    vi.spyOn(console, "warn").mockImplementationOnce(() => {});
    openURL.mockRejectedValue(new Error("no browser"));
    await openPage(<SignInScreen />);
    await press(screen.getByRole("link", { name: "Privacy policy" }));
    expect(alert).toHaveBeenCalledWith(
      "Page not opened",
      expect.stringContaining("https://jiten.tokyo/privacy"),
    );
  });

  it("Settings credits every source, with its licence", async () => {
    await openPage(<SettingsScreen />);
    const text = document.body.textContent;
    for (const credit of CREDITS) {
      expect(text).toContain(credit.text);
      if (credit.licence) expect(text).toContain(`Licensed under ${credit.licence}.`);
      await press(screen.getByRole("link", { name: `Source: ${credit.source}` }));
      expect(openURL).toHaveBeenLastCalledWith(credit.url);
    }
  });
});

it.each(CREDITS)("THIRD_PARTY_NOTICES.md says the same of $source", ({ source, licence, url }) => {
  const notices = readFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
  const section = notices.split(/^## /m).find((part) => part.includes(source));
  expect(section).toBeDefined();
  if (licence) expect(section).toContain(licence);
  expect(section).toContain(url);
});

it("Settings leaves out no source of THIRD_PARTY_NOTICES.md", () => {
  const notices = readFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
  // Settings credits data and assets, not the method of a course.
  const sections = notices.split(/^## /m).filter((part) => !/^(#|Acknowledgements)/.test(part));
  for (const section of sections)
    expect([section, CREDITS.some(({ url }) => section.includes(url))]).toEqual([section, true]);
});
