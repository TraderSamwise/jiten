import { useEffect, useMemo, useRef } from "react";
import { View, ActivityIndicator } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useNavigation } from "@react-navigation/native";
import { CommonActions } from "@react-navigation/native";
import { Text } from "@/components/ui/text";
import { useUserDb } from "@/db/user-provider";
import { getUserDrizzle } from "@/db/drizzle";
import { importArticle } from "@/lib/article-import";
import { alert } from "@/lib/confirm";
import { articleFromLink, type SharedArticle } from "@/lib/share-extension/article-link";
import { useSetAtom } from "jotai";
import { libraryTabAtom } from "@/stores/reader";

export default function ImportArticleScreen() {
  const params = useLocalSearchParams<Record<string, string>>();
  const router = useRouter();
  const navigation = useNavigation();
  const userDb = useUserDb();
  const drizzleDb = useMemo(() => (userDb ? getUserDrizzle(userDb) : null), [userDb]);
  const setLibraryTab = useSetAtom(libraryTabAtom);
  const imported = useRef(false);

  useEffect(() => {
    if (!drizzleDb || imported.current) return;
    imported.current = true;

    const refuse = (title: string, reason: string) => {
      alert(title, reason);
      router.replace("/reader" as any);
    };

    let article: SharedArticle;
    try {
      article = articleFromLink(params);
    } catch {
      refuse("Article not saved", "It did not arrive whole. Please share it again.");
      return;
    }
    const { title = "", content = "", url = "", byline = "", imageUrl = "", cut } = article;

    if (!content.trim()) {
      refuse("Nothing to read", "No text was found on that page, so it was not saved.");
      return;
    }

    importArticle(drizzleDb, { title, content, url, byline, imageUrl })
      .then((bookId) => {
        if (cut) {
          alert(
            "Article cut short",
            "It was too long to share whole. Only its beginning was saved.",
          );
        }
        // Set library to articles tab so going back lands on the right tab
        setLibraryTab("articles");
        // Reset the entire navigation tree atomically so the reader tab has
        // the correct stack [index, [bookId]] — same as tapping an existing
        // book. No intermediate screen flash, correct back gesture direction.
        navigation.dispatch(
          CommonActions.reset({
            index: 0,
            routes: [
              {
                name: "(tabs)",
                state: {
                  // The reader's position in this list, which TabRouter remaps
                  // by route name — so a tab added elsewhere cannot move it.
                  index: 3,
                  routes: [
                    { name: "dictionary" },
                    { name: "lists" },
                    { name: "learn" },
                    {
                      name: "reader",
                      state: {
                        index: 1,
                        routes: [{ name: "index" }, { name: "[bookId]", params: { bookId } }],
                      },
                    },
                    { name: "settings" },
                  ],
                },
              },
            ],
          }),
        );
      })
      .catch((e) => {
        console.error("Article import failed:", e);
        refuse("Article not saved", e instanceof Error ? e.message : "Unknown error");
      });
  }, [userDb]);

  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
      <ActivityIndicator size="large" />
      <Text className="mt-4 text-muted-foreground">Importing article…</Text>
    </View>
  );
}
