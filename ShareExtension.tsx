import { useEffect } from "react";
import { Text, View, ActivityIndicator, StyleSheet } from "react-native";
import { close, openHostApp, type InitialProps } from "expo-share-extension";

interface PreprocessingResults {
  title?: string;
  content?: string;
  url?: string;
  byline?: string;
  excerpt?: string;
  imageUrl?: string;
}

// Longer than this may not fit in a link.
const MAX_CONTENT = 200_000;

/** The link that hands an article to the app, where `app/import-article.tsx` stores it. */
export function articleLink(results: PreprocessingResults): string {
  const params = new URLSearchParams();
  // expo-router decodes a value twice, so a %20 in the text would arrive as a space.
  const set = (name: string, value?: string) => {
    if (value) params.set(name, value.replace(/%/g, "%25"));
  };
  set("title", results.title);
  set("url", results.url);
  set("byline", results.byline);
  set("imageUrl", results.imageUrl);
  const { content = "" } = results;
  // Not between the halves of a character.
  set("content", content.slice(0, MAX_CONTENT).replace(/[\ud800-\udbff]$/, ""));
  if (content.length > MAX_CONTENT) set("cut", "1");
  return `import-article?${params.toString()}`;
}

export default function ShareExtension({ preprocessingResults }: InitialProps) {
  useEffect(() => {
    const results = (preprocessingResults ?? {}) as PreprocessingResults;
    openHostApp(articleLink(results));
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
