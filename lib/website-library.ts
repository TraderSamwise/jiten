import { Platform } from "react-native";
import type { WrappedUserDb } from "@/db/user-db";

/**
 * On the website the library is in the browser alone, which may delete what a site has stored.
 * These notes are beside the database, so they can tell of one that was there.
 */
const NOTES = {
  /** The library had something of the user's when it was last looked at. */
  begun: "library-begun",
  /** It was made anew after that. */
  lost: "library-lost",
  /** When the browser was last asked to keep it. */
  asked: "library-asked-to-keep",
  /** When somebody was here first. */
  firstSeen: "first-seen",
} as const;

/** A tab can stay open for weeks, and a reload is no other visit. */
const FIRST_VISIT_MS = 12 * 60 * 60 * 1000;

/** A browser that has said no can say yes to somebody who comes more often. */
const ASK_AGAIN_MS = 30 * 24 * 60 * 60 * 1000;

const isWeb = Platform.OS === "web";

/** Of a browser that keeps no notes, nothing is known. */
function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function note(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch (err) {
    console.warn("[library] the browser keeps no note of it:", err);
  }
}

/** Lists of the user's own, studied ones, notes on kanji, and books that were added or begun. */
const OF_THE_USER = `SELECT
  EXISTS (SELECT 1 FROM lists WHERE deleted_at IS NULL AND (is_default = 0 OR study_position > 0)
    AND id NOT LIKE '\\_smart\\_%' ESCAPE '\\' AND id NOT LIKE '\\_marked\\_%' ESCAPE '\\')
  OR EXISTS (SELECT 1 FROM srs_cards WHERE deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM user_kanji_notes WHERE deleted_at IS NULL)
  OR EXISTS (SELECT 1 FROM books WHERE deleted_at IS NULL AND (is_default = 0 OR char_offset > 0))
  AS found`;

/** Called as the database is made, before anything is in it. */
export function noteNewLibrary() {
  if (read(NOTES.begun) === null) return;
  note(NOTES.begun, null);
  note(NOTES.lost, "1");
}

/** For who deletes it on purpose, or has read that it is gone. */
export function forgetOldLibrary() {
  note(NOTES.begun, null);
  note(NOTES.lost, null);
}

function isFirstVisit(): boolean {
  const firstSeen = read(NOTES.firstSeen);
  if (firstSeen === null) note(NOTES.firstSeen, String(Date.now()));
  return firstSeen === null || Date.now() - Number(firstSeen) < FIRST_VISIT_MS;
}

/** Also where the browser keeps no note of it, or a user would be asked on each page. */
let askedHere = -Infinity;

/** Firefox asks the user, and the others decide by themselves. */
async function askToKeep() {
  const { storage } = navigator;
  const askedAt = Math.max(askedHere, Number(read(NOTES.asked) ?? -Infinity));
  if (!storage?.persist || Date.now() - askedAt < ASK_AGAIN_MS) return;
  askedHere = Date.now();
  note(NOTES.asked, String(askedHere));
  if (!(await storage.persisted())) await storage.persist();
}

/**
 * Looks whether the user has anything here, and if so has the browser keep it, but not on a first
 * visit. True if there is nothing and there was something before.
 */
export async function lookAtLibrary(db: WrappedUserDb): Promise<boolean> {
  if (!isWeb) return false;
  const isFirst = isFirstVisit();
  const row = await db.getFirstAsync<{ found: number }>(OF_THE_USER);
  if (!row?.found) {
    note(NOTES.begun, null);
    return read(NOTES.lost) !== null;
  }
  note(NOTES.begun, "1");
  note(NOTES.lost, null);
  if (!isFirst)
    askToKeep().catch((err) => console.warn("[library] could not ask to keep it:", err));
  return false;
}
