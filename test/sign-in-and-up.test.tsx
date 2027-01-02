// @vitest-environment jsdom

/** The sign-in and sign-up pages before Clerk has loaded, as without a connection. */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ goBack: () => {} }));
vi.mock("react-native", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    View: Box,
    KeyboardAvoidingView: Box,
    ScrollView: Box,
    useWindowDimensions: () => ({ height: 800 }),
    TextInput: () => null,
    Platform: { OS: "web" },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/auth/ProviderButtons", () => ({ ProviderButtons: () => null }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress }: any) => <button onClick={onPress}>{label}</button>,
}));
vi.mock("@/lib/navigation", () => ({ useSafeGoBack: () => h.goBack }));
vi.mock("expo-router", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/auth", () => ({ withClerk: (Page: React.ComponentType) => Page }));
vi.mock("@clerk/clerk-expo", () => ({
  useSignIn: () => ({ isLoaded: false }),
  useSignUp: () => ({ isLoaded: false }),
}));

import SignInScreen from "@/app/sign-in";
import SignUpScreen from "@/app/sign-up";

afterEach(cleanup);

it.each([
  ["Sign In", SignInScreen],
  ["Sign Up", SignUpScreen],
])("%s says that it is not ready, and there is a way back", async (label, Screen) => {
  h.goBack = vi.fn();
  render(<Screen />);
  fireEvent.click(screen.getByText(label));
  await screen.findByText(/The sign-in service has not loaded.*connection/);
  fireEvent.click(screen.getByText("Back"));
  expect(h.goBack).toHaveBeenCalledOnce();
});
