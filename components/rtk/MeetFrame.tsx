import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, TextInput, View } from "react-native";

import { MnemonicEditor } from "@/components/MnemonicEditor";
import { MnemonicText } from "@/components/MnemonicText";
import { PrimitiveChips } from "@/components/PrimitiveChips";
import { ReportAiAnswer } from "@/components/ReportAiAnswer";
import { firstSentences } from "@/lib/wikitext";
import { StepPage } from "@/components/rtk/StepPage";
import { Pressable } from "@/components/ui/pressable";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import type { KanjiPrimitive } from "@/db/types";
import type { GenerationState } from "@/hooks/useMnemonicGeneration";
import type { CourseFrame } from "@/lib/rtk-course";

interface Props {
  frame: CourseFrame;
  primitives: KanjiPrimitive[];
  /** The learner's own keyword, when they have set one. */
  keyword: string | null;
  /** What the glyph actually depicts, when the dictionary knows. */
  glyphOrigin?: string | null;
  /** The story already saved for this frame, if any. */
  story: string | null;
  generation: GenerationState;
  /**
   * False only until the primitives are read: the story is better
   * with the primitives, so it is worth a moment's wait. Generation itself does
   * not need them.
   */
  canGenerate: boolean;
  onGenerate: (fresh: boolean) => void;
  /** With the keyword still in its field, if there is one. */
  onSave: (story: string, keywordDraft: string | null) => void;
  /** The story is being stored, and the page moves on after it. What is typed then would be lost. */
  saving?: boolean;
  /** Saves the learner's own keyword for this frame, replacing Heisig's. Rejects if it was not stored. */
  onKeyword: (keyword: string) => Promise<void>;
  /** Moves on from a frame that already has a story: met, not skipped. */
  onKeep: () => void;
  /** Shown when a save failed, so the learner knows their text is still here. */
  saveError?: string | null;
  onSkip: () => void;
}

function Action({
  label,
  hint,
  onPress,
  primary,
  disabled,
}: {
  label: string;
  hint?: string;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      className={`flex-1 items-center rounded-xl px-4 py-3 active:opacity-80 ${
        primary ? "bg-primary" : "border border-border bg-secondary"
      } ${disabled ? "opacity-40" : ""}`}
    >
      <Text
        className={`text-base font-semibold ${
          primary ? "text-primary-foreground" : "text-foreground"
        }`}
      >
        {label}
      </Text>
      {hint ? (
        <Text
          className={`text-xs ${primary ? "text-primary-foreground/80" : "text-muted-foreground"}`}
        >
          {hint}
        </Text>
      ) : null}
    </Pressable>
  );
}

/**
 * Meeting one frame: the kanji, its primitives, and the choice of writing a
 * story or having one written. A generated story lands in the same editor the
 * writing path uses, so there is one surface to learn and tweaking is editing.
 */
export function MeetFrame({
  frame,
  primitives,
  keyword,
  glyphOrigin,
  story,
  generation,
  canGenerate,
  onGenerate,
  onSave,
  onKeyword,
  onKeep,
  onSkip,
  saving = false,
  saveError,
}: Props) {
  // Only the learner's intent is state. The draft is derived, so no render ever
  // sets state and a regenerate cannot race the editor.
  const [opened, setOpened] = useState(0);
  // The editor instance the learner dismissed; a new one reopens on its own.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [keywordDraft, setKeywordDraft] = useState<string | null>(null);
  // `shown` alone may be a keyword that was refused, or stored since the field opened.
  const [keywordBefore, setKeywordBefore] = useState("");
  const [savingKeyword, setSavingKeyword] = useState(false);
  const [keywordFailed, setKeywordFailed] = useState(false);
  const storingKeyword = useRef<Promise<boolean> | null>(null);
  const leaving = useRef(false);
  // Set by Regenerate: an ask from inside the editor, so a story later than this
  // attempt may replace the text.
  const [askedAfter, setAskedAfter] = useState<number | null>(null);

  const shown = keyword ?? frame.keyword;
  const mine = generation.literal === frame.literal;
  const generated = mine && generation.story !== null;
  const loading = mine && generation.loading;
  const failed = mine && generation.message !== null;

  // A story that lands while the learner is writing their OWN must not replace
  // it: they opened the editor themselves and nothing warned them. Regenerate,
  // from inside the editor, is an explicit ask — that one does replace.
  const theirs = opened > 0 && (askedAfter === null || generation.attempt <= askedAfter);
  const takeGenerated = generated && !theirs;

  const draft = takeGenerated ? generation.story! : (story ?? "");
  // Remounting on a new attempt is what lets a regenerate replace the text:
  // MnemonicEditor reads initialValue once. A regenerate therefore discards
  // tweaks when the new story lands — but not while it is still on its way.
  const editorKey = `${frame.literal}:${takeGenerated ? generation.attempt : 0}:${opened}`;
  // Not `|| loading`: on the FIRST generate there is no story yet, and an empty
  // editor while waiting is worse than the spinner. A regenerate keeps the
  // editor because the hook keeps the story it already has.
  const editing = (opened > 0 || generated) && dismissed !== editorKey;
  // A move that still waits for the keyword would take the open editor with it.
  useEffect(() => {
    if (editing) leaving.current = false;
  }, [editing]);

  // Commits on blur as well as submit, like the kanji page: tapping away must
  // not discard what was typed. The field holds the only copy until it is stored.
  const storeKeyword = async (text: string) => {
    setSavingKeyword(true);
    setKeywordFailed(false);
    try {
      await onKeyword(text);
      setKeywordDraft(null);
      return true;
    } catch (err) {
      console.warn("[learn] could not save the keyword", err);
      setKeywordFailed(true);
      return false;
    } finally {
      storingKeyword.current = null;
      setSavingKeyword(false);
    }
  };
  const commitKeyword = () => {
    // With the story being saved, the keyword goes with it.
    if (keywordDraft === null || saving || storingKeyword.current) return;
    if (keywordDraft.trim() === keywordBefore && keywordBefore === shown) {
      setKeywordDraft(null);
      setKeywordFailed(false);
      return;
    }
    storingKeyword.current = storeKeyword(keywordDraft);
  };
  /** On a phone the tap that moves on leaves the focus in the keyword field. */
  const leave = async (moveOn: () => void) => {
    commitKeyword();
    if (!storingKeyword.current) return moveOn();
    // Two taps would skip the next frame.
    if (leaving.current) return;
    leaving.current = true;
    const stored = await storingKeyword.current;
    const stillLeaving = leaving.current;
    leaving.current = false;
    if (stored && stillLeaving) moveOn();
  };

  return (
    <StepPage>
      <View className="items-center">
        <Text className="text-xs text-muted-foreground">Kanji {frame.index}</Text>
        <Text className="text-7xl text-foreground">{frame.literal}</Text>
        {keywordDraft === null ? (
          <Pressable
            onPress={() => {
              setKeywordBefore(shown);
              setKeywordDraft(shown);
            }}
            disabled={saving}
            className="active:opacity-70"
            accessibilityLabel={`Edit keyword: ${shown}`}
          >
            <Text className="mt-1 text-xl font-semibold text-foreground">{shown}</Text>
          </Pressable>
        ) : (
          <TextInput
            className="mt-1 rounded-lg bg-secondary/50 px-3 py-1 text-xl font-semibold text-foreground"
            accessibilityLabel="Keyword"
            value={keywordDraft}
            onChangeText={setKeywordDraft}
            editable={!saving && !savingKeyword}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={commitKeyword}
            onBlur={commitKeyword}
          />
        )}
        {keywordFailed && !saving ? (
          <AnnouncedText className="text-sm text-destructive">
            That did not save. Try again.
          </AnnouncedText>
        ) : null}
      </View>

      <PrimitiveChips primitives={primitives} className="mt-4" />

      {/* The real history, offered beside the parts: often the better hook, and
          the one a learner cannot invent. Wiktionary, CC BY-SA 4.0. */}
      {glyphOrigin ? (
        <View className="mt-3 rounded-xl border border-border p-3">
          <Text className="text-xs text-muted-foreground">Where it comes from</Text>
          <Text className="mt-1 text-sm text-foreground">{firstSentences(glyphOrigin, 260)}</Text>
        </View>
      ) : null}

      {editing ? (
        <View className="mt-5">
          {failed ? (
            <AnnouncedText className="mb-2 text-sm text-destructive">
              {generation.message}
            </AnnouncedText>
          ) : null}
          {saveError ? (
            <AnnouncedText className="mb-2 text-sm text-destructive">{saveError}</AnnouncedText>
          ) : null}
          <View className="mb-2 flex-row items-center justify-between">
            <Text className="text-sm text-muted-foreground">Your story</Text>
            <Pressable
              onPress={() => {
                setDismissed(null);
                setAskedAfter(mine ? generation.attempt : 0);
                onGenerate(true);
              }}
              disabled={!canGenerate || loading || saving}
              className="rounded-lg border border-border px-3 py-1.5 active:opacity-70"
            >
              <Text className="text-xs font-medium text-foreground">
                {loading ? "Writing…" : "Regenerate"}
              </Text>
            </Pressable>
          </View>
          <MnemonicEditor
            key={editorKey}
            literal={frame.literal}
            initialValue={draft}
            primitives={primitives}
            saving={saving}
            onSave={(text) => {
              setKeywordFailed(false);
              onSave(text, keywordDraft);
            }}
            onCancel={() => setDismissed(editorKey)}
          />
          {/* With the story as the AI wrote it, and nothing of what the learner made of it. */}
          {takeGenerated && (
            <ReportAiAnswer
              about={`${frame.literal} (${shown})`}
              answer={generation.story}
              className="mt-3 self-start"
            />
          )}
        </View>
      ) : (
        <View className="mt-6 gap-3">
          {story ? (
            <View className="rounded-xl border border-border p-3">
              <MnemonicText
                mnemonic={story}
                selfKeyword={shown}
                primitives={primitives}
                className="text-base text-foreground"
              />
            </View>
          ) : canGenerate ? (
            <Text className="text-center text-sm text-muted-foreground">
              {primitives.length > 0
                ? `Make up a short story that ties the parts to “${shown}”. `
                : `Make up a short story that ties the shape of the kanji to “${shown}”. `}
              Later you are shown that word and recall the kanji, and the story brings it back.
            </Text>
          ) : null}

          {failed ? (
            <AnnouncedText className="text-sm text-destructive">{generation.message}</AnnouncedText>
          ) : null}

          {loading ? (
            <View className="items-center py-2">
              <ActivityIndicator />
              <Text className="mt-1 text-xs text-muted-foreground">Writing a story…</Text>
            </View>
          ) : null}

          <View className="flex-row gap-3">
            <Action
              label={story ? "Edit it" : "Write a story"}
              onPress={() => {
                setAskedAfter(null);
                setOpened((n) => n + 1);
              }}
            />
            <Action
              label="Generate"
              hint={canGenerate ? undefined : "its parts are loading…"}
              primary={!story}
              disabled={!canGenerate || loading}
              onPress={() => {
                setDismissed(null);
                // Nothing is being typed, so the story has nothing to spare.
                setOpened(0);
                leaving.current = false;
                onGenerate(false);
              }}
            />
          </View>

          {/* With a story in hand this is the action, so it carries the weight;
              without one it is still a button, not a line of small print. */}
          <View className="flex-row">
            <Action
              label={savingKeyword ? "Saving..." : story ? "Next kanji" : "Skip for now"}
              primary={!!story}
              onPress={() => leave(story ? onKeep : onSkip)}
            />
          </View>
        </View>
      )}
    </StepPage>
  );
}
