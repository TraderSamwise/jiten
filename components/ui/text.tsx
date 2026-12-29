import * as React from "react";
import { Text as RNText, type TextProps } from "react-native";
import { japaneseLang } from "@/lib/japanese-lang";
import { cn } from "@/lib/utils";

const Text = React.forwardRef<RNText, TextProps>(({ className, ...props }, ref) => {
  return (
    <RNText
      ref={ref}
      className={cn("text-base text-foreground", className)}
      {...japaneseLang(props.children)}
      {...props}
    />
  );
});
Text.displayName = "Text";

export { Text };
