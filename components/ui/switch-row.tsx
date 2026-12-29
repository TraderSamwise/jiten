import * as React from "react";
import { Switch, View } from "react-native";
import { cn } from "@/lib/utils";
import { Text } from "./text";

interface SwitchRowProps {
  /** Beside the switch, and its name for a screen reader. */
  label: string;
  /** Below the label. */
  hint?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  className?: string;
  labelClassName?: string;
}

export function SwitchRow({
  label,
  hint,
  value,
  onValueChange,
  className,
  labelClassName,
}: SwitchRowProps) {
  const name = <Text className={cn("text-sm text-foreground", labelClassName)}>{label}</Text>;
  return (
    <View className={cn("flex-row items-center justify-between", className)}>
      {hint ? (
        <View className="flex-1">
          {name}
          <Text className="text-xs text-muted-foreground">{hint}</Text>
        </View>
      ) : (
        name
      )}
      <Switch accessibilityLabel={label} value={value} onValueChange={onValueChange} />
    </View>
  );
}
