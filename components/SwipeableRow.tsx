import React, { useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { Pressable } from "@/components/ui/pressable";
import { RowActions } from "@/components/ui/row-actions";
import { Text } from "@/components/ui/text";

export interface SwipeAction {
  label: string;
  icon?: React.ComponentType<{ size: number; color: string }>;
  color: string;
  onPress: () => void;
}

interface SwipeableRowProps {
  actions: SwipeAction[];
  children: React.ReactNode;
}

function WebRow({ actions, children }: SwipeableRowProps) {
  const [hovered, setHovered] = useState(false);
  const [hasKeyFocus, setHasKeyFocus] = useState(false);
  const isShown = hovered || hasKeyFocus;
  const row = useRef<View>(null);
  // A browser says nothing of a focus that went away with its button.
  useEffect(() => {
    const element = row.current as unknown as Element;
    if (!element.contains(document.activeElement)) setHasKeyFocus(false);
  }, [actions.length]);

  return (
    <View
      ref={row}
      className="relative"
      // @ts-expect-error - web-only mouse events
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      // Not after a click, which would leave the buttons behind once the mouse is gone. A field
      // is always `:focus-visible`.
      onFocus={(e) =>
        setHasKeyFocus((e.target as unknown as Element).matches("button:focus-visible"))
      }
      onBlur={() => setHasKeyFocus(false)}
    >
      {children}
      {actions.length > 0 && (
        // Always there for Tab and screen readers. Unseen, it lets a touch through to the row.
        <View
          className="absolute right-2 top-0 bottom-0 flex-row items-center gap-1"
          style={{ opacity: isShown ? 1 : 0 }}
          pointerEvents={isShown ? "auto" : "none"}
        >
          {actions.map((action, index) => (
            <Pressable
              // The focus stays on "Import" as it becomes "Remove", but does not go from a
              // button that is gone to the next one.
              key={`${actions.length} ${index}`}
              onPress={action.onPress}
              accessibilityLabel={action.label}
              className="h-8 w-8 items-center justify-center rounded-md"
              style={{ backgroundColor: action.color }}
            >
              {action.icon && <action.icon size={16} color="#fff" />}
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

function NativeRow({ actions, children }: SwipeableRowProps) {
  const swipeableRef = useRef<any>(null);

  // Lazy-load to avoid importing on web
  const ReanimatedSwipeable = require("react-native-gesture-handler/ReanimatedSwipeable").default;

  const renderRightActions = () => (
    <View className="flex-row">
      {actions.map((action) => (
        <Pressable
          key={action.label}
          onPress={() => {
            action.onPress();
            swipeableRef.current?.close();
          }}
          className="w-[75px] items-center justify-center"
          style={{ backgroundColor: action.color }}
        >
          {action.icon && <action.icon size={20} color="#fff" />}
          <Text className="mt-1 text-center text-xs font-medium text-white">{action.label}</Text>
        </Pressable>
      ))}
    </View>
  );

  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      renderRightActions={renderRightActions}
      overshootRight={false}
      rightThreshold={40}
    >
      <RowActions.Provider value={actions}>{children}</RowActions.Provider>
    </ReanimatedSwipeable>
  );
}

export function SwipeableRow(props: SwipeableRowProps) {
  if (Platform.OS === "web") {
    return <WebRow {...props} />;
  }
  return <NativeRow {...props} />;
}
