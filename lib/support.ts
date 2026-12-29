import { Linking } from "react-native";

import { alert } from "@/lib/confirm";

export const SUPPORT_EMAIL = "support@jiten.tokyo";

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
