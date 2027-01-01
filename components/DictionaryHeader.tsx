import React, { useCallback, useRef } from "react";
import { View, Platform, TextInput } from "react-native";
import { useRouter, useNavigation, useFocusEffect } from "expo-router";
import { CommonActions } from "@react-navigation/native";
import { useSafeGoBack, headerBgClass } from "@/lib/navigation";
import { hasNavigatedThisSession, markSessionNavigated } from "@/lib/session-navigation";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackHeaderProps } from "@react-navigation/native-stack";
import { Input } from "@/components/ui/input";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { useSearchStore, type SearchMode } from "@/stores/search";
import { useDatabase } from "@/db/provider";
import { ChevronLeft } from "@/lib/icons";

const MODE_LABELS: Record<SearchMode, string> = {
  normal: "文",
  kanji: "漢",
  radical: "部",
  names: "名",
  counter: "数",
};

const MODE_NAMES: Record<SearchMode, string> = {
  normal: "words",
  kanji: "kanji",
  radical: "radicals",
  names: "names",
  counter: "counters",
};

const MODE_CYCLE: Record<SearchMode, SearchMode> = {
  normal: "kanji",
  kanji: "radical",
  radical: "names",
  names: "counter",
  counter: "normal",
};

const MODE_CYCLE_NO_EXT: Record<SearchMode, SearchMode> = {
  normal: "kanji",
  kanji: "radical",
  radical: "normal",
  names: "normal",
  counter: "normal",
};

export function DictionaryHeader({ back, options, route }: NativeStackHeaderProps) {
  const insets = useSafeAreaInsets();
  const goBack = useSafeGoBack("/dictionary");
  const query = useSearchStore((s) => s.query);
  const setQuery = useSearchStore((s) => s.setQuery);
  const searchMode = useSearchStore((s) => s.searchMode);
  const setSearchMode = useSearchStore((s) => s.setSearchMode);
  const { extendedDb } = useDatabase();
  const router = useRouter();
  const navigation = useNavigation();
  const inputRef = useRef<TextInput>(null);
  const isIndex = route.name === "index";
  // A kanji's page opens the search by component above itself.
  const { routes } = navigation.getState() ?? { routes: [] };
  const below = routes[routes.findIndex(({ key }) => key === route.key) - 1];
  const canGoBack = !isIndex || (!!below && below.name !== "index");

  const popToRoot = useCallback(() => {
    const state = navigation.getState();
    if (!state) return;
    if (Platform.OS === "web") {
      router.replace("/dictionary" as any);
    } else {
      // A link may have opened the stack without its first page.
      const first = state.routes[0].name === "index" ? state.routes[0] : { name: "index" };
      navigation.dispatch(
        CommonActions.reset({ ...state, index: 0, routes: [first] } as typeof state),
      );
    }
  }, [navigation, router]);

  const handleSubmit = () => {
    if (!isIndex && query.trim()) {
      popToRoot();
    }
  };

  const cycleMode = () => {
    const cycle = extendedDb ? MODE_CYCLE : MODE_CYCLE_NO_EXT;
    setSearchMode(cycle[searchMode]);
    // The page of a word or a kanji has nothing to search in.
    if (!isIndex) popToRoot();
  };

  const showInput = searchMode !== "radical";

  useFocusEffect(
    useCallback(() => {
      // Opening the app onto the dictionary shouldn't raise the keyboard; coming
      // back to it — from a word, or another tab — should. Marked on every
      // dictionary focus, so a cold start deep into the stack still counts the
      // trip back to the index as a return.
      const isReturnVisit = hasNavigatedThisSession();
      markSessionNavigated();

      if (!isIndex || !showInput || !isReturnVisit) return;

      const timer = setTimeout(() => inputRef.current?.focus(), 100);
      return () => clearTimeout(timer);
    }, [isIndex, showInput]),
  );

  return (
    <View
      style={{ paddingTop: Platform.OS === "web" ? 3 : insets.top }}
      className={`border-b border-border ${headerBgClass}`}
    >
      <View className="flex-row items-center gap-2 px-4 pb-2 pt-2">
        {canGoBack && (
          <Pressable onPress={goBack} hitSlop={8} className="py-1" accessibilityLabel="Back">
            <ChevronLeft size={24} className="text-primary" />
          </Pressable>
        )}

        {showInput ? (
          <Input
            ref={inputRef}
            className="flex-1"
            placeholder={`Search ${MODE_NAMES[searchMode]}`}
            accessibilityLabel="Search"
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={handleSubmit}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            clearButtonMode="while-editing"
            {...(Platform.OS === "web" && {
              enterKeyHint: "search" as any,
            })}
          />
        ) : isIndex ? (
          <View className="flex-1 h-11 justify-center rounded-lg border border-border px-3">
            <Text className="text-muted-foreground">Tap radicals to filter kanji</Text>
          </View>
        ) : (
          <Pressable
            onPress={popToRoot}
            className="flex-1 h-11 justify-center rounded-lg border border-border px-3 active:opacity-70"
          >
            <Text className="text-muted-foreground">Back to the radicals</Text>
          </Pressable>
        )}

        <Pressable
          onPress={cycleMode}
          accessibilityLabel={`Search mode: ${MODE_NAMES[searchMode]}`}
          hitSlop={8}
          className="h-10 w-10 items-center justify-center rounded-lg bg-secondary active:opacity-70"
        >
          <Text className="text-lg font-bold text-foreground">{MODE_LABELS[searchMode]}</Text>
        </Pressable>

        {options.headerRight?.({ canGoBack: !!back, tintColor: undefined })}
      </View>
    </View>
  );
}
