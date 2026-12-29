import React, { useRef } from "react";
import { ScrollView } from "react-native";

interface Props {
  /** The learner has to read what has just come up at the end, and tap the button below it. */
  showsEnd?: boolean;
  children: React.ReactNode;
}

/** A step of the course that scrolls when it is taller than the window. Not for one to draw in. */
export function StepPage({ showsEnd = false, children }: Props) {
  const page = useRef<ScrollView>(null);
  return (
    <ScrollView
      ref={page}
      className="flex-1"
      contentContainerClassName="p-4"
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      alwaysBounceVertical={false}
      // Only then is it as tall as its end.
      onContentSizeChange={() => showsEnd && page.current?.scrollToEnd()}
    >
      {children}
    </ScrollView>
  );
}
