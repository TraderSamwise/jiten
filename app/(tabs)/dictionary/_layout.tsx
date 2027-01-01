import { Stack } from "expo-router";
import { DictionaryHeader } from "@/components/DictionaryHeader";
import { guardPages } from "@/components/FeatureGuard";

export { ErrorBoundary } from "@/components/ErrorBoundary";

const PageLayout = guardPages({ "primitive/[id]": "rtk" }, "/dictionary");

export default function DictionaryLayout() {
  return (
    <Stack
      screenLayout={PageLayout}
      screenOptions={{
        header: (props) => <DictionaryHeader {...props} />,
      }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen name="word/[id]" />
      <Stack.Screen name="kanji/[literal]" />
      <Stack.Screen name="counter/[counterId]" />
      <Stack.Screen name="name/[id]" />
      <Stack.Screen name="primitive/[id]" />
      <Stack.Screen name="gloss-group" />
    </Stack>
  );
}
