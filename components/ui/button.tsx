import * as React from "react";
import { View } from "react-native";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { Pressable, type PressableProps } from "./pressable";
import { Text } from "./text";

const buttonVariants = cva("flex-row items-center justify-center rounded-lg", {
  variants: {
    variant: {
      default: "bg-primary",
      secondary: "bg-secondary",
      outline: "border border-border bg-transparent",
      ghost: "bg-transparent",
      destructive: "bg-destructive",
    },
    size: {
      // At least as tall as one line needs: a longer label gets a second one, and large text its room.
      default: "min-h-11 px-4 py-1",
      sm: "min-h-9 px-3 py-0.5",
      lg: "min-h-12 px-6 py-1",
      icon: "h-10 w-10",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
});

const buttonTextVariants = cva("shrink text-center font-medium", {
  variants: {
    variant: {
      default: "text-primary-foreground",
      secondary: "text-secondary-foreground",
      outline: "text-foreground",
      ghost: "text-foreground",
      destructive: "text-destructive-foreground",
    },
    size: {
      default: "text-base",
      sm: "text-sm",
      lg: "text-lg",
      icon: "text-base",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
});

interface ButtonProps extends PressableProps, VariantProps<typeof buttonVariants> {
  label?: string;
  /** Shown in place of the label, which keeps its room and stays the name. */
  children?: React.ReactNode;
}

const Button = React.forwardRef<React.ComponentRef<typeof Pressable>, ButtonProps>(
  ({ className, variant, size, label, children, ...props }, ref) => {
    return (
      <Pressable
        ref={ref}
        className={cn(buttonVariants({ variant, size }), props.disabled && "opacity-50", className)}
        {...props}
      >
        <Text className={cn(buttonTextVariants({ variant, size }), children && "opacity-0")}>
          {label}
        </Text>
        {children && (
          <View className="absolute inset-0 items-center justify-center">{children}</View>
        )}
      </Pressable>
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
