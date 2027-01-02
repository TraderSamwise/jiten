import React, { useEffect, useRef, useState } from "react";
import { Platform, View, ActivityIndicator } from "react-native";
import { useRouter } from "expo-router";
import { useNavigation } from "@react-navigation/native";
import { ArticleOffer } from "@/components/ArticleOffer";
import { PageReader } from "@/components/PageReader";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { useUserDb } from "@/db/user-provider";
import { useTextParams } from "@/hooks/useTextParams";
import { findPushedOutBy, importArticle, type ArticleData } from "@/lib/article-import";
import { alert, confirm } from "@/lib/confirm";
import {
  articleFromLink,
  LONGEST_NAME,
  MOST_CHARACTERS,
  shorten,
  type SharedArticle,
} from "@/lib/share-extension/article-link";
import { openedIn } from "@/lib/opened-in";
import { looksLikeSignInPage } from "@/lib/share-extension/sign-in-page";
import { addressOf, withoutPage } from "@/lib/share-extension/without-page";
import { plainSiteOf } from "@/lib/web-address";
import { useSetAtom } from "jotai";
import { libraryTabAtom } from "@/stores/reader";

type LinkParams = Record<string, string>;

/** What is shown before it is stored, and what the user is told of then. */
interface Offer {
  article: ArticleData;
  pushedOut: { id: string; title: string }[];
  store: () => void;
}

/** Another article shared while this screen is open only changes its parameters. */
export default function ImportArticleScreen() {
  const params = useTextParams<LinkParams>();
  const waiting = useRef<Waiting | null>(null);
  return <ImportArticle key={JSON.stringify(params)} params={params} waiting={waiting} />;
}

/** The app's own share button leaves the article in a file, which only that can do. Any other link has it. */
async function readArticle(params: LinkParams): Promise<SharedArticle | null> {
  if (!params.file) return articleFromLink(params);
  if (Platform.OS !== "ios") throw new Error("Only iOS has the share button.");
  const { readLeftArticle } = await import("@/lib/share-extension/article-file");
  return readLeftArticle(params.file);
}

/** What is to be stored, or the page that has to be read for it first, or why there is neither. */
interface Arrived {
  article?: SharedArticle;
  /** Only the app's own share button can have a page opened. */
  address?: string;
  isText?: true;
  reason?: "old" | "broken" | "unread" | "empty" | "nothing" | "onlyPages";
}

/** With a page that has no text, what came beside it can still help. */
function sortOut(article: SharedArticle | null, isFile: boolean): Arrived {
  if (!article) return { reason: "old" };
  if (article.content?.trim()) return { article };
  const rest = withoutPage(article.other ?? {});
  if (!rest) return { reason: article.url ? "empty" : article.other ? "nothing" : "onlyPages" };
  if ("article" in rest) return { article: { ...rest.article, cut: article.cut }, isText: true };
  return isFile ? { address: rest.address } : { reason: "unread" };
}

const REASONS = {
  broken: ["Article not saved", "It did not arrive whole. Please share it again."],
  unread: [
    "Page not opened",
    "Jiten could not read that page. Check your connection. If the page opens in Safari, share it from there.",
  ],
  empty: ["Nothing to read", "No text was found on that page, so it was not saved."],
  nothing: ["Nothing to read", "There was no page, link or text in what you shared."],
  // That of a build before 29 leaves nothing of a link or a text, and does not say so.
  onlyPages: [
    "Nothing to read",
    "The share button of this version only takes web pages from Safari. Open the page there and share it again.",
  ],
} as const;

/** The library opens much sooner, unless it is upgraded or does not open at all. */
const LATE_MS = 10_000;

/** What the share button brought and is not stored yet, for the article that takes its place. */
interface Waiting {
  name: string;
  /** The addresses of its page, or else its text: it can be shared once more. */
  what: string[];
}

interface ImportArticleProps {
  params: LinkParams;
  waiting: React.RefObject<Waiting | null>;
}

function ImportArticle({ params, waiting }: ImportArticleProps) {
  const router = useRouter();
  const navigation = useNavigation();
  const userDb = useUserDb();
  const setLibraryTab = useSetAtom(libraryTabAtom);
  const imported = useRef(false);
  const [offer, setOffer] = useState<Offer | null>(null);
  // Once another article has taken this one's place, only that one may navigate.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsLate(true), LATE_MS);
    return () => clearTimeout(timer);
  }, []);

  const [arrived, setArrived] = useState<Arrived | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    /** Of what was shared before. Not if that is only shared once more. */
    const tellLost = (what?: string) => {
      const lost = waiting.current;
      waiting.current = null;
      if (lost && !lost.what.includes(what ?? ""))
        alert("Not saved", `${lost.name} was not saved yet. Please share it again.`);
    };
    readArticle(params)
      .then((article) => sortOut(article, !!params.file))
      .then(
        (found) => {
          const { address, article } = found;
          const what = address ?? addressOf(article?.url) ?? article?.content;
          tellLost(what);
          const name = address ? plainSiteOf(address) : `"${article?.title || "Your article"}"`;
          if (params.file && name && what) waiting.current = { name, what: [what] };
          if (address) setAddress(address);
          else setArrived(found);
        },
        (err) => {
          console.warn("[import-article] Could not read the article:", err);
          tellLost();
          setArrived({ reason: "broken" });
        },
      );
  }, []);

  async function takePage(article: SharedArticle) {
    if (!article.content?.trim()) return setArrived({ reason: "unread" });
    // A link can lead on to another address, which Safari then gives for the same page.
    const end = addressOf(article.url);
    if (end) waiting.current?.what.push(end);
    try {
      const { keepArticle } = await import("@/lib/share-extension/article-file");
      keepArticle(params.file, article);
    } catch (err) {
      console.warn("[import-article] The page is read again if the link comes again:", err);
    }
    setArrived({ article });
  }

  useEffect(() => {
    if (!userDb || !arrived || imported.current) return;
    imported.current = true;
    waiting.current = null;

    const refuse = (title: string, reason: string) => {
      alert(title, reason);
      if (shown.current) router.replace("/reader" as any);
    };

    const { article, reason, isText } = arrived;
    if (reason === "old") {
      // It was opened long ago, and is in the library if it was stored.
      if (shown.current) router.replace("/reader" as any);
      return;
    }
    if (!article) {
      const [title, why] = REASONS[reason ?? "nothing"];
      return refuse(title, why);
    }
    const textOf = (part: unknown) => (typeof part === "string" ? part : "");
    const data = {
      title: shorten(textOf(article.title), LONGEST_NAME),
      content: shorten(textOf(article.content), MOST_CHARACTERS),
      url: textOf(article.url),
      byline: shorten(textOf(article.byline), LONGEST_NAME),
      imageUrl: textOf(article.imageUrl),
    };

    const cut = article.cut || data.content.length < textOf(article.content).length;

    const fail = (e: unknown) => {
      console.error("Article import failed:", e);
      refuse("Article not saved", e instanceof Error ? e.message : "Unknown error");
    };

    /** With `mayGo`, no other unsaved article goes for it. */
    const store = async (mayGo?: string[]) => {
      const isWanted =
        isText ||
        !looksLikeSignInPage(data) ||
        (await confirm(
          "This looks like a sign-in page",
          "The article itself may not have been shared. If so, sign in on the site in your browser, open the article there and share it again.\n\nSave this page anyway?",
        ));
      if (!isWanted) {
        if (shown.current) router.replace("/reader" as any);
        return;
      }
      openStored(await importArticle(userDb, data, mayGo));
    };

    const openStored = (bookId: string) => {
      if (cut) {
        alert("Article cut short", "It was too long to share whole. Only its beginning was saved.");
      }
      if (!shown.current) return;
      // Set library to articles tab so going back lands on the right tab
      setLibraryTab("articles");
      navigation.dispatch(openedIn("reader", { name: "[bookId]", params: { bookId } }));
    };

    // Whoever shared it with the app's own button has said so there.
    if (params.file) {
      store().catch(fail);
      return;
    }
    findPushedOutBy(userDb, data).then((pushedOut) => {
      const mayGo = pushedOut.map(({ id }) => id);
      setOffer({ article: data, pushedOut, store: () => void store(mayGo).catch(fail) });
    }, fail);
  }, [userDb, arrived]);

  if (offer)
    return (
      <ArticleOffer
        title={offer.article.title}
        url={offer.article.url}
        pushedOut={offer.pushedOut.map(({ title }) => title)}
        onImport={() => {
          setOffer(null);
          offer.store();
        }}
        onCancel={() => router.replace("/reader" as any)}
      />
    );

  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 24 }}>
      <ActivityIndicator size="large" />
      <Text className="mt-4 text-muted-foreground">
        {address ? `Opening ${plainSiteOf(address)}…` : "Opening article…"}
      </Text>
      {address && !arrived && (
        <PageReader
          address={address}
          onRead={takePage}
          onFail={() => setArrived({ reason: "unread" })}
        />
      )}
      {isLate && !userDb && (
        <AnnouncedText className="mt-4 text-center text-foreground">
          The article is not saved yet, as your library has not opened. If this stays so, close
          Jiten, open it again and share the article once more.
        </AnnouncedText>
      )}
    </View>
  );
}
