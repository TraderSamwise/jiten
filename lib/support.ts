import { Linking } from "react-native";

import { alert } from "@/lib/confirm";

export const SUPPORT_EMAIL = "support@jiten.tokyo";
/** Plain pages in `public/`, which open without the app. */
export const PRIVACY_URL = "https://jiten.tokyo/privacy";
export const SUPPORT_URL = "https://jiten.tokyo/support";

/** Opens a website in the browser, or says its address if that fails. */
export async function openPage(url: string): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch (err) {
    console.warn("[support] could not open a page", err);
    alert("Page not opened", `Your browser could not be opened. The page is at ${url}.`);
  }
}

/**
 * Opens a mail for the user to send. A phone tells if it has no app for that, and then the user is
 * told where to write. A browser does not, so the address has to be on the page as well.
 */
export async function writeToSupport(subject = "", body = ""): Promise<void> {
  const query = [
    subject && `subject=${encodeURIComponent(subject)}`,
    body && `body=${encodeURIComponent(body)}`,
  ].filter(Boolean);
  try {
    await Linking.openURL(`mailto:${SUPPORT_EMAIL}${query.length ? `?${query.join("&")}` : ""}`);
  } catch (err) {
    console.warn("[support] could not open a mail", err);
    alert("No mail app", `Your mail app could not be opened. Please write to ${SUPPORT_EMAIL}.`);
  }
}
