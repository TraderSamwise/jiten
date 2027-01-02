import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useRouter } from "expo-router";
import { useNavigation } from "@react-navigation/native";
import { aozoraTitle } from "@tradersamwise/jiten-reader-core";
import { ImportProgress } from "@/components/ImportProgress";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { useUserDb } from "@/db/user-provider";
import { isElsewhereError } from "@/db/web-lock";
import { tellListNotImported, useListImport } from "@/hooks/useListImport";
import { useStoreBook } from "@/hooks/useStoreBook";
import { useTextParams } from "@/hooks/useTextParams";
import { alert, confirm } from "@/lib/confirm";
import { decodeFile } from "@/lib/decode-text";
import {
  finishIncoming,
  incomingFile,
  nameIn,
  pathOfDone,
  readIncoming,
} from "@/lib/incoming-file";
import { isBackup, isListFile } from "@/lib/list-transfer";
import { openedIn } from "@/lib/opened-in";
import { readBookText } from "@/lib/read-book-text";

/** Another file opened while this page is there only changes the number. */
export default function ImportFileScreen() {
  const { number } = useTextParams<{ number?: string }>();
  return <ImportFile key={number} number={number} />;
}

/** The library opens much sooner, unless it is upgraded or does not open at all. */
const LATE_MS = 10_000;

/** A text or a list that another app gave to this one. Nothing is stored before the user agrees. */
function ImportFile({ number }: { number?: string }) {
  const router = useRouter();
  const navigation = useNavigation();
  const userDb = useUserDb();
  const storeBook = useStoreBook();
  const { importList, importing } = useListImport();
  const isBegun = useRef(false);
  // Once another file has taken this one's place, only that one may navigate.
  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);

  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsLate(true), LATE_MS);
    return () => clearTimeout(timer);
  }, []);

  /** Asks, stores, and gives the path of what is to be shown then. */
  async function open(address: string): Promise<string> {
    const name = nameIn(address);
    let isList = false;
    try {
      const decoded = decodeFile(await readIncoming(address));
      if (isBackup(decoded.text)) {
        alert(
          "This is a backup",
          "Nothing was changed. To restore it, choose Import Data here in Settings.",
        );
        return "/settings";
      }
      isList = isListFile(decoded.text, name);
      if (isList) {
        const id = await importList(decoded.text);
        return id ? `/lists/${id}` : "/lists";
      }

      const text = await readBookText(decoded);
      if (text === null) return "/reader";
      const beginning = text.trim().slice(0, 100);
      const title = aozoraTitle(text)?.title ?? (name || beginning.split("\n")[0].slice(0, 40));
      const isWanted = await confirm(
        "Import this book?",
        `"${title}", ${text.length.toLocaleString("en-US")} characters\n\n${beginning}${text.trim().length > 100 ? "…" : ""}`,
      );
      return isWanted ? `/reader/${await storeBook(name || title, text)}` : "/reader";
    } catch (err) {
      console.warn("[import-file] The file was not imported:", err);
      if (isList) tellListNotImported(err);
      else if (isClosedUserDbConnectionError(err) && !isElsewhereError(err))
        alert("File not opened", "The account changed before the import began.");
      else alert("File not opened", err instanceof Error ? err.message : "Unknown error");
      return isList ? "/lists" : "/reader";
    }
  }

  useEffect(() => {
    if (!userDb || isBegun.current) return;
    isBegun.current = true;

    const go = (path: string) => {
      if (!isShown.current) return;
      const [, tab, id] = path.split("/");
      if (!id) router.replace(path as any);
      else if (tab === "lists")
        navigation.dispatch(openedIn("lists", { name: "[id]", params: { id } }));
      else navigation.dispatch(openedIn("reader", { name: "[bookId]", params: { bookId: id } }));
    };

    const file = incomingFile(number);
    if (!file) return go("/reader");
    (async () => {
      const before = await pathOfDone(file);
      if (before) return go(before);
      const path = await open(file.address);
      await finishIncoming(file, path);
      go(path);
    })();
  }, [userDb]);

  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 24 }}>
      <ActivityIndicator size="large" />
      <Text className="mt-4 text-muted-foreground">Opening the file…</Text>
      {isLate && !userDb && (
        <AnnouncedText className="mt-4 text-center text-foreground">
          The file is not open yet, as your library has not opened. If this stays so, close Jiten,
          open it again and open the file once more.
        </AnnouncedText>
      )}
      <ImportProgress done={importing} />
    </View>
  );
}
