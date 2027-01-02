import React, { useEffect, useState } from "react";
import { Linking, View, TextInput, useWindowDimensions } from "react-native";
import { useAtom } from "jotai";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Pressable } from "@/components/ui/pressable";
import { SwitchRow } from "@/components/ui/switch-row";
import { useUserDb } from "@/db/user-provider";
import { getUserDrizzle } from "@/db/drizzle";
import { changeList } from "@/lib/study-place";
import { useFeature } from "@/stores/flags";
import { useListsStore } from "@/stores/lists";
import {
  flashcardFlipAnimationAtom,
  flashcardSwipeAnimationAtom,
  flashcardButtonAnimationAtom,
} from "@/stores/settings";
import { alert, confirm } from "@/lib/confirm";
import { isVoiceRecognitionAvailable, requestVoicePermissions } from "@/lib/voice-recognition";
import { useSync } from "@/db/sync-provider";
import { withoutKeyword } from "@/lib/card-faces";
import { validSteps } from "@/lib/learning-steps";
import type { CardFace, FlashcardMode, WordList } from "@/db/types";
import { DEFAULT_NEW_PER_SESSION } from "@/stores/simple-srs";

interface FlashcardSettingsModalProps {
  visible: boolean;
  onClose: (requiresReload?: boolean) => void;
  /** As a `Dialog` has it. */
  onDismiss?: () => void;
  listId: string;
  onStartStudy?: () => void;
  /** The list when it is kept out of the lists store (a flagged or smart review). */
  list?: WordList;
  /** Hands back what was saved, for a caller holding `list` itself. */
  onSaved?: (updates: Partial<WordList>) => void;
}

const FACE_OPTIONS: { key: CardFace; label: string }[] = [
  { key: "kanji", label: "Kanji" },
  { key: "kana", label: "Reading" },
  { key: "english", label: "Meaning" },
  // The RTK frame's keyword, as against the dictionary's meanings.
  { key: "keyword", label: "Keyword" },
  { key: "mnemonic", label: "Mnemonic" },
];

const MODE_OPTIONS: { key: FlashcardMode; label: string; about: string }[] = [
  {
    key: "add_order",
    label: "Sequential",
    about: "Every card once, in the order of the list. Those you miss are asked again.",
  },
  {
    key: "simple_srs",
    label: "Simple SRS",
    about: "Cards you know come back later and later, and those you miss come back soon.",
  },
  {
    key: "srs",
    label: "FSRS",
    about: "Like Simple SRS, but it works out for each card when you would begin to forget it.",
  },
];

/** Of "Sequential" and of "Normal". On the narrowest phone they fit beside each other so. */
const MODE_WIDTH = 66;
const INPUT_WIDTH = 44;

interface ChoiceProps {
  label: string;
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
  /** What the longest label beside it needs at the usual size of text. Grown, the row wraps. */
  minWidth?: number;
  className: string;
}

function Choice({ label, selected, onPress, disabled, minWidth, className }: ChoiceProps) {
  const { fontScale } = useWindowDimensions();
  return (
    <Pressable
      onPress={onPress}
      style={minWidth !== undefined && { minWidth: minWidth * fontScale }}
      selected={selected}
      disabled={disabled}
      className={`items-center rounded-lg border py-2 ${className} ${
        selected ? "border-primary bg-primary/10" : "border-border"
      } ${disabled ? "opacity-40" : ""}`}
    >
      <Text
        className={`text-sm font-medium ${selected ? "text-primary" : "text-muted-foreground"}`}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function FlashcardSettingsModal({
  visible,
  onClose,
  onDismiss,
  listId,
  onStartStudy,
  list: listOutsideStore,
  onSaved,
}: FlashcardSettingsModalProps) {
  const userDb = useUserDb();
  const { markDirty } = useSync();
  const storeList = useListsStore((s) => s.lists.find((l) => l.id === listId));
  const list = storeList ?? listOutsideStore;
  const updateList = useListsStore((s) => s.updateList);

  const [mode, setMode] = useState<FlashcardMode>("add_order");
  const [frontFaces, setFrontFaces] = useState<CardFace[]>(["kanji"]);
  const [backFaces, setBackFaces] = useState<CardFace[]>(["english"]);
  const [autoPlayAudio, setAutoPlayAudio] = useState(false);
  const [confusionDetection, setConfusionDetection] = useState(true);
  const [voiceMode, setVoiceMode] = useState(false);
  const [typingMode, setTypingMode] = useState(false);
  const [mnemonicCloze, setMnemonicCloze] = useState(false);
  const [flipAnimation, setFlipAnimation] = useAtom(flashcardFlipAnimationAtom);
  const [swipeAnimation, setSwipeAnimation] = useAtom(flashcardSwipeAnimationAtom);
  const [buttonAnimation, setButtonAnimation] = useAtom(flashcardButtonAnimationAtom);
  const [learningStepsText, setLearningStepsText] = useState("");
  const [relearningStepsText, setRelearningStepsText] = useState("");
  const [newPerSessionText, setNewPerSessionText] = useState("");
  const [hasKanjiEntries, setHasKanjiEntries] = useState(false);

  // The keyword is the course's, and the cloze asks for it. Without the course a list keeps
  // them for when it is back, unless something else is chosen meanwhile.
  const hasRtk = useFeature("rtk");
  const shownFaces = (faces: CardFace[]) => (hasRtk ? [...faces] : withoutKeyword(faces));
  const faceOptions = FACE_OPTIONS.filter(({ key }) => key !== "keyword" || hasRtk);

  const inputMode = voiceMode
    ? "voice"
    : typingMode
      ? "typing"
      : mnemonicCloze && hasRtk
        ? "cloze"
        : "normal";

  // One way of being asked at a time: a card cannot want a reading typed and
  // a keyword recalled at once.
  function setInputMode(m: "normal" | "voice" | "typing" | "cloze") {
    setVoiceMode(m === "voice");
    setTypingMode(m === "typing");
    setMnemonicCloze(m === "cloze");
  }

  useEffect(() => {
    if (visible && list) {
      setMode(list.flashcardMode);
      setFrontFaces(shownFaces(list.frontFaces));
      setBackFaces(shownFaces(list.backFaces));
      setAutoPlayAudio(list.autoPlayAudio);
      setConfusionDetection(list.confusionDetection !== false);
      setVoiceMode(list.voiceMode ?? false);
      setTypingMode(list.typingMode ?? false);
      setMnemonicCloze(list.mnemonicCloze ?? false);
      setLearningStepsText(list.learningSteps ? list.learningSteps.join(", ") : "");
      setRelearningStepsText(list.relearningSteps ? list.relearningSteps.join(", ") : "");
      setNewPerSessionText(list.newPerSession != null ? String(list.newPerSession) : "");
    }
  }, [visible, list, hasRtk]);

  useEffect(() => {
    if (!visible || !userDb || !listId) return;
    userDb
      .getFirstAsync<{ n: number }>(
        "SELECT 1 AS n FROM list_entries WHERE list_id = ? AND kanji_literal IS NOT NULL AND deleted_at IS NULL LIMIT 1",
        [listId],
      )
      .then((row) => setHasKanjiEntries(row != null))
      .catch(() => setHasKanjiEntries(false));
  }, [visible, userDb, listId]);

  function toggleFace(current: CardFace[], setter: (v: CardFace[]) => void, face: CardFace) {
    if (current.includes(face)) {
      if (current.length > 1) {
        setter(current.filter((f) => f !== face));
      }
    } else {
      setter([...current, face]);
    }
  }

  function parseSteps(text: string): string[] | null {
    const trimmed = text.trim();
    if (!trimmed) return null;
    return validSteps(trimmed.split(",").map((s) => s.trim()));
  }

  // One number per list: simple SRS takes it for each session, FSRS for the study day.
  const newLabel = mode === "srs" ? "New cards a day" : "New cards per session";

  async function handleSave() {
    if (!userDb) return;

    // Empty means "use the default", not zero: a cap of 0 would send a list
    // with nothing due straight to the done screen. The input does not show for
    // a sequential list, which keeps whatever it already stored rather than
    // having NULL written over it.
    let newPerSession: number | null = list?.newPerSession ?? null;
    if (mode !== "add_order") {
      newPerSession = null;
      if (newPerSessionText.trim()) {
        const parsed = Number(newPerSessionText.trim());
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
          alert("Invalid number", `${newLabel} must be a whole number from 1 to 500.`);
          return;
        }
        newPerSession = parsed;
      }
    }

    // Validate learning steps if provided
    let learningSteps: string[] | null = null;
    let relearningSteps: string[] | null = null;
    if (mode === "srs") {
      if (learningStepsText.trim()) {
        learningSteps = parseSteps(learningStepsText);
        if (!learningSteps) {
          alert(
            "Invalid Steps",
            "Learning steps must be comma-separated values like 1m, 10m, 1h, 1d",
          );
          return;
        }
      }
      if (relearningStepsText.trim()) {
        relearningSteps = parseSteps(relearningStepsText);
        if (!relearningSteps) {
          alert("Invalid Steps", "Relearning steps must be comma-separated values like 10m, 1h");
          return;
        }
      }
    }

    const arrEq = (a: unknown[] | null | undefined, b: unknown[] | null | undefined) =>
      JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
    const [front, back] = [
      { chosen: frontFaces, stored: list?.frontFaces },
      { chosen: backFaces, stored: list?.backFaces },
    ].map(({ chosen, stored }) => (stored && arrEq(chosen, shownFaces(stored)) ? stored : chosen));

    // Detect noop — skip save + reload if nothing changed. Always run through the
    // UPDATE in setup mode so configured=1 gets written and we navigate to study.
    if (list && !onStartStudy) {
      const unchanged =
        mode === list.flashcardMode &&
        arrEq(front, list.frontFaces) &&
        arrEq(back, list.backFaces) &&
        autoPlayAudio === list.autoPlayAudio &&
        confusionDetection === (list.confusionDetection !== false) &&
        voiceMode === (list.voiceMode ?? false) &&
        typingMode === (list.typingMode ?? false) &&
        mnemonicCloze === (list.mnemonicCloze ?? false) &&
        arrEq(learningSteps, list.learningSteps) &&
        arrEq(relearningSteps, list.relearningSteps) &&
        newPerSession === (list.newPerSession ?? null);
      if (unchanged) {
        onClose(false);
        return;
      }
    }

    const updatedAt = await changeList(getUserDrizzle(userDb), listId, (now) =>
      userDb.runAsync(
        "UPDATE lists SET flashcard_mode = ?, front_faces = ?, back_faces = ?, auto_play_audio = ?, confusion_detection = ?, voice_mode = ?, typing_mode = ?, mnemonic_cloze = ?, learning_steps = ?, relearning_steps = ?, new_per_session = ?, configured = 1, updated_at = ? WHERE id = ?",
        [
          mode,
          JSON.stringify(front),
          JSON.stringify(back),
          autoPlayAudio ? 1 : 0,
          confusionDetection ? 1 : 0,
          voiceMode ? 1 : 0,
          typingMode ? 1 : 0,
          mnemonicCloze ? 1 : 0,
          learningSteps ? JSON.stringify(learningSteps) : null,
          relearningSteps ? JSON.stringify(relearningSteps) : null,
          newPerSession,
          now,
          listId,
        ],
      ),
    );
    const updates: Partial<WordList> = {
      configured: true,
      flashcardMode: mode,
      frontFaces: front,
      backFaces: back,
      autoPlayAudio,
      confusionDetection,
      voiceMode,
      typingMode,
      mnemonicCloze,
      learningSteps,
      relearningSteps,
      newPerSession,
      updatedAt,
    };
    updateList(listId, updates);
    onSaved?.(updates);
    markDirty();
    if (onStartStudy) {
      onStartStudy();
    } else {
      // The queue is rebuilt for a changed mode and for a changed new-card cap:
      // the cap decides how many cards the session loads, so leaving it until
      // the next session means the setting looks ignored.
      onClose(mode !== list?.flashcardMode || newPerSession !== (list?.newPerSession ?? null));
    }
  }

  return (
    <Dialog
      visible={visible}
      onClose={() => onClose(false)}
      onDismiss={onDismiss}
      title="Flashcard Settings"
      actions={
        <View className="flex-row gap-2">
          <Button
            className="flex-1"
            variant="outline"
            label="Cancel"
            onPress={() => onClose(false)}
          />
          <Button
            className="flex-1"
            label={onStartStudy ? "Start Study" : "Save"}
            onPress={handleSave}
          />
        </View>
      }
    >
      {/* Mode toggle */}
      <Text className="mt-3 text-sm font-medium text-muted-foreground mb-2">Mode</Text>
      <View role="group" accessibilityLabel="Mode" className="flex-row flex-wrap gap-2 mb-2">
        {MODE_OPTIONS.map(({ key, label }) => (
          <Choice
            key={key}
            label={label}
            selected={mode === key}
            onPress={() => setMode(key)}
            minWidth={MODE_WIDTH}
            className="flex-1"
          />
        ))}
      </View>

      <Text className="mb-4 text-xs text-muted-foreground">
        {MODE_OPTIONS.find(({ key }) => key === mode)?.about}
      </Text>

      {/* Learning steps (FSRS only) */}
      {mode === "srs" && (
        <View className="mb-4">
          <Text className="text-sm font-medium text-muted-foreground mb-2">Learning steps</Text>
          <TextInput
            accessibilityLabel="Learning steps"
            value={learningStepsText}
            onChangeText={setLearningStepsText}
            placeholder="1m, 10m"
            className="border border-border rounded-lg px-3 py-2 text-sm text-foreground mb-3 placeholder:text-muted-foreground"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text className="text-sm font-medium text-muted-foreground mb-2">Relearning steps</Text>
          <TextInput
            accessibilityLabel="Relearning steps"
            value={relearningStepsText}
            onChangeText={setRelearningStepsText}
            placeholder="10m"
            className="border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground"
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
      )}

      {mode !== "add_order" && (
        <View className="mb-4">
          <Text className="text-sm font-medium text-muted-foreground mb-2">{newLabel}</Text>
          <TextInput
            accessibilityLabel={newLabel}
            value={newPerSessionText}
            onChangeText={setNewPerSessionText}
            placeholder={String(DEFAULT_NEW_PER_SESSION)}
            keyboardType="number-pad"
            className="border border-border rounded-lg px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground"
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text className="text-xs text-muted-foreground mt-2">
            {mode === "srs"
              ? "With nine in ten right, each new card a day means about eight reviews a day after a year."
              : "Each new card costs about ten reviews a day once it settles in."}
          </Text>
        </View>
      )}

      {mode !== "add_order" && (
        <Text className="mb-4 text-xs text-muted-foreground">
          Hold &quot;Pass&quot; to rate a card as Easy.
          {mode === "srs" && " Learned cards have a button for it."}
        </Text>
      )}

      {/* Front faces */}
      <Text className="text-sm font-medium text-muted-foreground mb-2">Front</Text>
      <View role="group" accessibilityLabel="Front" className="flex-row flex-wrap gap-2 mb-4">
        {faceOptions.map(({ key, label }) => {
          const disabled = (key === "mnemonic" || key === "keyword") && !hasKanjiEntries;
          return (
            <Choice
              key={key}
              label={label}
              selected={frontFaces.includes(key) && !disabled}
              onPress={() => toggleFace(frontFaces, setFrontFaces, key)}
              disabled={disabled}
              className="px-3"
            />
          );
        })}
      </View>

      {/* Back faces */}
      <Text className="text-sm font-medium text-muted-foreground mb-2">Back</Text>
      <View role="group" accessibilityLabel="Back" className="flex-row flex-wrap gap-2 mb-4">
        {faceOptions.map(({ key, label }) => {
          const disabled = (key === "mnemonic" || key === "keyword") && !hasKanjiEntries;
          return (
            <Choice
              key={key}
              label={label}
              selected={backFaces.includes(key) && !disabled}
              onPress={() => toggleFace(backFaces, setBackFaces, key)}
              disabled={disabled}
              className="px-3"
            />
          );
        })}
      </View>

      {/* Toggle switches */}
      <SwitchRow
        label="Play audio on reveal"
        value={autoPlayAudio}
        onValueChange={setAutoPlayAudio}
        className="py-2"
      />

      {mode !== "add_order" && (
        <SwitchRow
          label="Similar word detection"
          value={confusionDetection}
          onValueChange={setConfusionDetection}
          className="py-2"
        />
      )}

      <SwitchRow
        label="Flip animation"
        value={flipAnimation}
        onValueChange={setFlipAnimation}
        className="py-2"
      />

      <SwitchRow
        label="Swipe animation"
        value={swipeAnimation}
        onValueChange={setSwipeAnimation}
        className="py-2"
      />

      <SwitchRow
        label="Button animation"
        value={buttonAnimation}
        onValueChange={setButtonAnimation}
        className="py-2 mb-3"
      />

      {/* Input mode */}
      <Text className="text-sm font-medium text-muted-foreground mb-2">Input mode</Text>
      <View role="group" accessibilityLabel="Input mode" className="flex-row flex-wrap gap-2 mb-1">
        <Choice
          label="Normal"
          selected={inputMode === "normal"}
          minWidth={INPUT_WIDTH}
          onPress={() => setInputMode("normal")}
          className="flex-1"
        />
        <Choice
          label="Voice"
          selected={inputMode === "voice"}
          minWidth={INPUT_WIDTH}
          onPress={async () => {
            if (!isVoiceRecognitionAvailable())
              return alert("Voice does not work here", "You need the Jiten app for it.");
            if (await requestVoicePermissions()) return setInputMode("voice");
            const wantsSettings = await confirm(
              "Voice is not allowed yet",
              "With Voice you say the answer, so Jiten needs the microphone and speech recognition. Allow what is off in the settings, then choose Voice again.\n\nOpen the settings now?",
            );
            if (wantsSettings)
              await Linking.openSettings().catch(() =>
                alert(
                  "The settings did not open",
                  "Please open them yourself, and find Jiten there.",
                ),
              );
          }}
          className="flex-1"
        />
        <Choice
          label="Typing"
          selected={inputMode === "typing"}
          minWidth={INPUT_WIDTH}
          onPress={() => setInputMode("typing")}
          className="flex-1"
        />
        {/* Only a kanji card has a mnemonic to blank. */}
        {hasRtk && (
          <Choice
            label="Cloze"
            selected={inputMode === "cloze"}
            minWidth={INPUT_WIDTH}
            onPress={() => setInputMode("cloze")}
            disabled={!hasKanjiEntries}
            className="flex-1"
          />
        )}
      </View>
      {inputMode === "typing" ? (
        <Text className="mb-1 text-xs text-muted-foreground">
          You type the reading of a word. If the front would show it, the card asks with the kanji
          or the meaning instead.
        </Text>
      ) : null}
      {inputMode === "cloze" ? (
        <Text className="mb-1 text-xs text-muted-foreground">
          A kanji card shows your own story, and you fill in its keyword. A kanji without a story is
          asked as usual.
        </Text>
      ) : null}
    </Dialog>
  );
}
