import React, { lazy, Suspense } from "react";
import { Platform, View } from "react-native";
import { useColorScheme } from "nativewind";
import Svg, { Path } from "react-native-svg";
import { FormError } from "@/components/auth/fields";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { useProviderSignIn } from "@/hooks/useProviderSignIn";
import { offeredProviders, PROVIDER_NAMES, type Provider } from "@/lib/provider-sign-in";
import { cn } from "@/lib/utils";

// Not at once, as an older build has nothing behind it.
const NativeAppleButton = lazy(() => import("@/components/auth/NativeAppleButton"));

// Apple's own button has text of 43% of its height, and the others are to be no smaller.
const HEIGHT = 44;
const TEXT = { fontSize: 19, lineHeight: 24 };
const RADIUS = 8;

const APPLE_LOGO =
  "M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701";
const GOOGLE_LOGO = [
  [
    "#EA4335",
    "M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z",
  ],
  [
    "#4285F4",
    "M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z",
  ],
  [
    "#FBBC05",
    "M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z",
  ],
  [
    "#34A853",
    "M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z",
  ],
];

export interface ButtonProps {
  disabled: boolean;
  onPress: () => void;
}

interface DrawnButtonProps extends ButtonProps {
  provider: Provider;
  className: string;
  color: string;
  children: React.ReactNode;
}

function DrawnButton({ provider, className, color, children, ...props }: DrawnButtonProps) {
  const label = `Continue with ${PROVIDER_NAMES[provider]}`;
  return (
    <Pressable
      className={cn(
        "flex-row items-center justify-center",
        className,
        props.disabled && "opacity-50",
      )}
      style={{ height: HEIGHT, borderRadius: RADIUS }}
      accessibilityLabel={label}
      {...props}
    >
      {children}
      <Text className="ml-2 font-medium" style={{ ...TEXT, color }}>
        {label}
      </Text>
    </Pressable>
  );
}

function AppleButton(props: ButtonProps) {
  const isDark = useColorScheme().colorScheme === "dark";
  if (Platform.OS === "ios")
    return (
      <Suspense fallback={<View style={{ height: HEIGHT }} />}>
        <NativeAppleButton isDark={isDark} height={HEIGHT} radius={RADIUS} {...props} />
      </Suspense>
    );
  const color = isDark ? "#000000" : "#FFFFFF";
  return (
    <DrawnButton
      provider="apple"
      className={isDark ? "bg-white" : "bg-black"}
      color={color}
      {...props}
    >
      <Svg width={18} height={18} viewBox="0 0 24 24">
        <Path d={APPLE_LOGO} fill={color} />
      </Svg>
    </DrawnButton>
  );
}

/** Google's light button, also in the dark, where Apple's is white too. */
function GoogleButton(props: ButtonProps) {
  return (
    <DrawnButton
      provider="google"
      className="border border-[#747775] bg-white"
      color="#1F1F1F"
      {...props}
    >
      <Svg width={18} height={18} viewBox="0 0 48 48">
        {GOOGLE_LOGO.map(([fill, d]) => (
          <Path key={fill} fill={fill} d={d} />
        ))}
      </Svg>
    </DrawnButton>
  );
}

function Buttons({ providers }: { providers: Provider[] }) {
  const { error, loading, signInWith } = useProviderSignIn();
  return (
    <View className="mb-3">
      <View className="gap-3 mb-3">
        {providers.map((provider) => {
          const ProviderButton = provider === "apple" ? AppleButton : GoogleButton;
          return (
            <ProviderButton
              key={provider}
              disabled={loading}
              onPress={() => signInWith(provider)}
            />
          );
        })}
      </View>
      <FormError error={error} />
      <Text className="text-sm text-muted-foreground text-center">or</Text>
    </View>
  );
}

/** Above the form of the sign-in and sign-up page. Nothing where no provider is offered. */
export function ProviderButtons() {
  const providers = offeredProviders();
  return providers.length ? <Buttons providers={providers} /> : null;
}
