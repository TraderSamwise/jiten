import React, { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useRouter } from "expo-router";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Dialog } from "@/components/ui/dialog";
import { useIsSignedOut } from "@/lib/auth";
import { ChevronRight } from "@/lib/icons";

interface GamesModalProps {
  visible: boolean;
  onClose: () => void;
  listId: string;
}

type Game = "typing-game" | "context-game" | "fill-blank" | "connect-game";

function AiNote() {
  const needsAccount = useIsSignedOut();
  return (
    <Text className="mt-0.5 text-xs text-muted-foreground">
      {needsAccount
        ? "The sentences are written by AI. Needs a free account."
        : "The sentences are written by AI."}
    </Text>
  );
}

export function GamesModal({ visible, onClose, listId }: GamesModalProps) {
  const router = useRouter();
  const [loading, setLoading] = useState<Game | null>(null);

  // Not as it closes, or a second Enter while it fades out opens the game twice, and not in
  // `onDismiss`, which Android never calls.
  useEffect(() => {
    if (visible) setLoading(null);
  }, [visible]);

  function start(game: Game) {
    setLoading(game);
    // After a frame that shows it is loading, as opening a game holds the app up.
    setTimeout(() => {
      onClose();
      router.push(`/lists/${game}?listId=${listId}`);
    }, 100);
  }

  return (
    <Dialog visible={visible} onClose={onClose} backgroundCloses={loading === null} title="Games">
      <View className="mt-3 gap-3">
        <Pressable
          onPress={() => start("typing-game")}
          disabled={loading !== null}
          className="flex-row items-center justify-between rounded-lg border border-border px-4 py-3"
          style={loading !== null ? { opacity: 0.5 } : undefined}
        >
          <View className="min-w-0 flex-1">
            <Text className="text-base font-medium text-foreground">Typing Game</Text>
            <Text className="text-sm text-muted-foreground">Type readings as words flow by</Text>
          </View>
          {loading === "typing-game" ? (
            <ActivityIndicator size="small" />
          ) : (
            <ChevronRight size={20} className="text-muted-foreground" />
          )}
        </Pressable>

        <Pressable
          onPress={() => start("context-game")}
          disabled={loading !== null}
          className="flex-row items-center justify-between rounded-lg border border-border px-4 py-3"
          style={loading !== null ? { opacity: 0.5 } : undefined}
        >
          <View className="min-w-0 flex-1">
            <Text className="text-base font-medium text-foreground">Read in Context</Text>
            <Text className="text-sm text-muted-foreground">
              Type the reading of the highlighted word
            </Text>
            <AiNote />
          </View>
          {loading === "context-game" ? (
            <ActivityIndicator size="small" />
          ) : (
            <ChevronRight size={20} className="text-muted-foreground" />
          )}
        </Pressable>

        <Pressable
          onPress={() => start("fill-blank")}
          disabled={loading !== null}
          className="flex-row items-center justify-between rounded-lg border border-border px-4 py-3"
          style={loading !== null ? { opacity: 0.5 } : undefined}
        >
          <View className="min-w-0 flex-1">
            <Text className="text-base font-medium text-foreground">Fill in the Blank</Text>
            <Text className="text-sm text-muted-foreground">
              Choose the word that completes the sentence
            </Text>
            <AiNote />
          </View>
          {loading === "fill-blank" ? (
            <ActivityIndicator size="small" />
          ) : (
            <ChevronRight size={20} className="text-muted-foreground" />
          )}
        </Pressable>

        <Pressable
          onPress={() => start("connect-game")}
          disabled={loading !== null}
          className="flex-row items-center justify-between rounded-lg border border-border px-4 py-3"
          style={loading !== null ? { opacity: 0.5 } : undefined}
        >
          <View className="min-w-0 flex-1">
            <Text className="text-base font-medium text-foreground">Connect Game</Text>
            <Text className="text-sm text-muted-foreground">
              Swipe to match kanji, readings, and meanings
            </Text>
          </View>
          {loading === "connect-game" ? (
            <ActivityIndicator size="small" />
          ) : (
            <ChevronRight size={20} className="text-muted-foreground" />
          )}
        </Pressable>
      </View>
    </Dialog>
  );
}
