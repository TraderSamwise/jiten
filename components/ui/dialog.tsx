import * as React from "react";
import { Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cn } from "@/lib/utils";
import { Text } from "./text";
import { COLUMN_WIDTHS, useIsTablet } from "@/lib/use-container-width";

/** None at all on web: the focus trap of react-native-web also stops at a tabindex of -1. */
const NO_FOCUS = Platform.OS === "web" ? (null as unknown as undefined) : -1;

interface DialogBackgroundProps {
  /** Without it a tap does nothing. */
  onPress?: () => void;
  /** Offers it to a keyboard and a screen reader too, for want of a button that closes. */
  isOnlyWayOut?: boolean;
  className?: string;
}

/**
 * Goes beside the content of a `Modal`, never around it: iOS does not offer what is inside a
 * `Pressable`. It comes after the content, which needs `z-10`, as the first focus goes to
 * whatever is first.
 */
function DialogBackground({ onPress, isOnlyWayOut, className }: DialogBackgroundProps) {
  const props = { testID: "dialog-background", className: cn("absolute inset-0", className) };
  if (!onPress) return <View {...props} />;
  if (isOnlyWayOut)
    return (
      <Pressable
        {...props}
        // A browser may make a button no larger than its text, whatever its edges are. Not on a
        // phone, where these would leave out the padding around the content.
        className={cn(props.className, "web:h-full web:w-full")}
        role="button"
        aria-label="Close"
        onPress={onPress}
      />
    );
  return (
    <Pressable {...props} accessible={false} aria-hidden tabIndex={NO_FOCUS} onPress={onPress} />
  );
}

/** Takes the first focus on web, so that Enter sets nothing off there. */
function DialogTitle({ className, ...props }: React.ComponentProps<typeof Text>) {
  return (
    <View tabIndex={-1} className="web:outline-none">
      <Text role="heading" className={className} {...props} />
    </View>
  );
}

interface DialogProps {
  visible: boolean;
  title: string;
  /** Escape, Android's back button and a tap on the background. Without it there is only `actions`. */
  onClose?: () => void;
  /** Once it is gone and the focus is back where it was. Android never calls it. */
  onDismiss?: () => void;
  backgroundCloses?: boolean;
  /** The buttons at the bottom, which stay in view like the title. One has to close it. */
  actions?: React.ReactNode;
  maxWidth?: number;
  children: React.ReactNode;
}

/** A dialog in the middle of the window, never taller than it. */
function Dialog({
  visible,
  title,
  onClose,
  onDismiss,
  backgroundCloses = true,
  actions,
  maxWidth = COLUMN_WIDTHS.form,
  children,
}: DialogProps) {
  const insets = useSafeAreaInsets();
  const isTablet = useIsTablet();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      onDismiss={onDismiss}
      aria-label={title}
    >
      <View
        className="flex-1 justify-center px-6"
        // The same at both ends, to keep it in the middle.
        style={{ paddingVertical: Math.max(insets.top, insets.bottom) + 12 }}
      >
        <View
          className="z-10 shrink overflow-hidden rounded-2xl border border-border bg-background"
          style={
            Platform.OS === "web" || isTablet
              ? { maxWidth, width: "100%", alignSelf: "center" }
              : undefined
          }
        >
          {/* Not in what scrolls: Chrome lets that take the focus, and it would come first. */}
          <View className="px-5 pt-5">
            <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
          </View>
          <ScrollView
            contentContainerClassName={cn("px-5 pt-1", actions ? "pb-1" : "pb-5")}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            alwaysBounceVertical={false}
          >
            {children}
          </ScrollView>
          {actions && <View className="px-5 pb-5 pt-3">{actions}</View>}
        </View>
        <DialogBackground
          className="bg-black/50"
          onPress={backgroundCloses ? onClose : undefined}
          isOnlyWayOut={!actions}
        />
      </View>
    </Modal>
  );
}

export { Dialog, DialogBackground, DialogTitle };
