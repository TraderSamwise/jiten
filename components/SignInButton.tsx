import React from "react";
import { useRouter } from "expo-router";
import { Button } from "@/components/ui/button";

/** From where it is, and back there once signed in: see `LeaveAuthScreen`. */
export function SignInButton({ className }: { className?: string }) {
  const router = useRouter();
  return (
    <Button
      size="sm"
      label="Sign In"
      onPress={() => router.push("/sign-in")}
      className={className}
    />
  );
}
