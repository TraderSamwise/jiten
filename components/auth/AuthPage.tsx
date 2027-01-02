import React, { useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PageLinks } from "@/components/PageLinks";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { useSafeGoBack } from "@/lib/navigation";
import { COLUMN_WIDTHS, useIsTablet } from "@/lib/use-container-width";

const IS_IOS = Platform.OS === "ios";
const MARGIN = 12;
const COLUMN = { width: "100%", maxWidth: COLUMN_WIDTHS.form, alignSelf: "center" } as const;

/** In the middle of the room above the keyboard, and scrolls where that is too low for it. */
export function AuthPage({
  title,
  hasBack = true,
  children,
}: {
  title: string;
  /** False on a step that has a way back of its own, to the step before. */
  hasBack?: boolean;
  children: React.ReactNode;
}) {
  const goBack = useSafeGoBack("/dictionary");
  const insets = useSafeAreaInsets();
  const windowHeight = useWindowDimensions().height;
  const isTablet = useIsTablet();
  const [height, setHeight] = useState(windowHeight);
  return (
    <KeyboardAvoidingView
      className="flex-1 bg-background"
      // Not "height", see study.tsx.
      behavior="padding"
      onLayout={IS_IOS ? (e) => setHeight(e.nativeEvent.layout.height) : undefined}
      // On iOS the page is a sheet, which begins below the top of the window. On an iPad it also
      // ends above the bottom, so there the page makes more room than it has to.
      keyboardVerticalOffset={IS_IOS ? windowHeight - height : 0}
    >
      <ScrollView
        contentContainerClassName="grow justify-center px-8"
        // The same at both ends, to keep it in the middle. The sheet is clear of the status bar.
        contentContainerStyle={{
          paddingVertical: MARGIN + (IS_IOS ? 0 : Math.max(insets.top, insets.bottom)),
        }}
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical={false}
      >
        <View style={isTablet ? COLUMN : undefined}>
          <Text role="heading" className="text-3xl font-bold text-foreground text-center mb-8">
            {title}
          </Text>
          {children}
          {hasBack && <Button className="mt-3" variant="ghost" label="Back" onPress={goBack} />}
          <PageLinks className="mt-6 justify-center" />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
