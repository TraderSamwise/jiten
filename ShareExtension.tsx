import { useEffect } from "react";
import { Text, View, ActivityIndicator, StyleSheet } from "react-native";
import { close, openHostApp, type InitialProps } from "expo-share-extension";
import { articleLink, type SharedArticle } from "@/lib/share-extension/article-link";

export default function ShareExtension({ preprocessingResults }: InitialProps) {
  useEffect(() => {
    const results = (preprocessingResults ?? {}) as SharedArticle;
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
