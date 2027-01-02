import { useEffect, useRef, useState } from "react";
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
import { articleFromLink, type SharedArticle } from "@/lib/share-extension/article-link";
import { openedIn } from "@/lib/opened-in";
import { looksLikeSignInPage } from "@/lib/share-extension/sign-in-page";
import { plainSiteOf, webAddress } from "@/lib/web-address";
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
  return <ImportArticle key={JSON.stringify(params)} params={params} />;
}

/** The app's own share button leaves the article in a file, which only that can do. Any other link has it. */
async function readArticle(params: LinkParams): Promise<SharedArticle | null> {
  if (!params.file) return articleFromLink(params);
  if (Platform.OS !== "ios") throw new Error("Only iOS has the share button.");
  const { readLeftArticle } = await import("@/lib/share-extension/article-file");
  return readLeftArticle(params.file);
}

/** The library opens much sooner, unless it is upgraded or does not open at all. */
const LATE_MS = 10_000;

function ImportArticle({ params }: { params: LinkParams }) {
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

  const [arrived, setArrived] = useState<{
    article: SharedArticle | null;
    /** Why there is none. Without a reason it was opened long ago. */
    reason?: "broken" | "unread";
  } | null>(null);
  /** The page that has to be read first. Only the app's own share button can ask for that. */
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    readArticle(params).then(
      (article) => {
        const link = params.file ? webAddress(article?.link) : null;
        if (link) setAddress(link);
        else setArrived({ article });
      },
      (err) => {
        console.warn("[import-article] Could not read the article:", err);
        setArrived({ article: null, reason: "broken" });
      },
    );
  }, []);

  useEffect(() => {
    if (!userDb || !arrived || imported.current) return;
    imported.current = true;

    const refuse = (title: string, reason: string) => {
      alert(title, reason);
      if (shown.current) router.replace("/reader" as any);
    };

    const { article, reason } = arrived;
    if (!article && !reason) {
      // It was opened long ago, and is in the library if it was stored.
      if (shown.current) router.replace("/reader" as any);
      return;
    }
    if (reason === "unread") {
      refuse(
        "Page not opened",
        "Jiten could not read that page. Check your connection. If the page opens in Safari, share it from there.",
      );
      return;
    }
    if (!article) {
      refuse("Article not saved", "It did not arrive whole. Please share it again.");
      return;
    }
    const { cut } = article;
    const textOf = (part: unknown) => (typeof part === "string" ? part : "");
    const data = {
      title: textOf(article.title),
      content: textOf(article.content),
      url: textOf(article.url),
      byline: textOf(article.byline),
      imageUrl: textOf(article.imageUrl),
    };

    if (!data.content.trim()) {
      refuse("Nothing to read", "No text was found on that page, so it was not saved.");
      return;
    }

    const fail = (e: unknown) => {
      console.error("Article import failed:", e);
      refuse("Article not saved", e instanceof Error ? e.message : "Unknown error");
    };

    /** With `mayGo`, no other unsaved article goes for it. */
    const store = async (mayGo?: string[]) => {
      const isWanted =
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
          onRead={(article) =>
            setArrived(article.content?.trim() ? { article } : { article: null, reason: "unread" })
          }
          onFail={() => setArrived({ article: null, reason: "unread" })}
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
