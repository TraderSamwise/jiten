import React, { useRef } from "react";
import { ScrollView } from "react-native";
import { useSidePadding } from "@/lib/use-container-width";

interface Props {
  /** The learner has to read what has just come up at the end, and tap the button below it. */
  showsEnd?: boolean;
  children: React.ReactNode;
}

/** A step of the course that scrolls when it is taller than the window. Not for one to draw in. */
export function StepPage({ showsEnd = false, children }: Props) {
  const side = useSidePadding("list", "px-4");
  const page = useRef<ScrollView>(null);
  const hasShownEnd = useRef(false);
  /** Not before the page has grown, and once: the learner may have scrolled back since. */
  const showEnd = () => {
    if (!showsEnd || hasShownEnd.current) return;
    hasShownEnd.current = true;
    page.current?.scrollToEnd();
  };
  return (
    <ScrollView
      ref={page}
      className="flex-1"
      contentContainerClassName="py-4"
      contentContainerStyle={{ paddingHorizontal: side }}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      alwaysBounceVertical={false}
      onContentSizeChange={showEnd}
    >
      {children}
    </ScrollView>
  );
}
