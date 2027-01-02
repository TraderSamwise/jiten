import { useEffect } from "react";
import { Text, View, ActivityIndicator, StyleSheet } from "react-native";
import { close, openHostApp, type InitialProps } from "expo-share-extension";
import { leaveArticle } from "@/lib/share-extension/article-file";
import {
  articleLink,
  sharedWithoutPage,
  type SharedArticle,
} from "@/lib/share-extension/article-link";

/** A link that only names the article, or has it, about which the app asks before it saves it. */
function linkFor(article: SharedArticle): string {
  try {
    return leaveArticle(article);
  } catch (err) {
    console.warn("[ShareExtension] The article goes into the link:", err);
    return articleLink(article);
  }
}

/** Only Safari gives the page itself. Any other app has a link or a text. */
export default function ShareExtension({ preprocessingResults, url, text }: InitialProps) {
  useEffect(() => {
    const page = preprocessingResults as SharedArticle | undefined;
    openHostApp(linkFor(page ?? sharedWithoutPage(url, text)));
    close();
  }, []);

  return (
    <View style={styles.container}>
      <ActivityIndicator size="large" color="#999" />
      <Text style={styles.text}>Saving article...</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#1a1a2e",
  },
  text: {
    marginTop: 16,
    color: "#999",
    fontSize: 16,
  },
});
