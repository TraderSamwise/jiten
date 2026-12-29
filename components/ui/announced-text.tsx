import * as React from "react";
import type { TextProps } from "react-native";
import { useAnnouncement } from "@/hooks/useAnnouncement";
import { Text } from "./text";

/** Text that comes up away from the focus, such as an error. A screen reader is told of it. */
export function AnnouncedText({ children, ...props }: TextProps) {
  useAnnouncement(React.Children.toArray(children).join(""));
  return <Text {...props}>{children}</Text>;
}
