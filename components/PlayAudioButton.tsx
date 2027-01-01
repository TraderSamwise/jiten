import React, { useEffect, useRef, useState } from "react";
import { Volume2, VolumeX } from "@/lib/icons";
import { useDatabase } from "@/db/provider";
import { playEntryAudio } from "@/lib/audio";
import { tellNotFetched } from "@/lib/recordings";
import { Pressable } from "@/components/ui/pressable";

interface PlayAudioButtonProps {
  entryId: number;
  size?: number;
}

export function PlayAudioButton({ entryId, size = 20 }: PlayAudioButtonProps) {
  const { recordings } = useDatabase();
  const [hasAudio, setHasAudio] = useState(false);
  const [playing, setPlaying] = useState(false);
  /** The last tap could not play it. Said in words only once, so the button shows it each time. */
  const [isMissing, setIsMissing] = useState(false);
  /** Null once the button is gone: a failure can come long after the tap. */
  const shown = useRef<number | null>(null);
  useEffect(() => {
    shown.current = entryId;
    return () => {
      shown.current = null;
    };
  }, [entryId]);

  useEffect(() => {
    if (!recordings) return;
    setIsMissing(false);
    recordings
      .has(entryId)
      .then(setHasAudio)
      .catch(() => setHasAudio(false));
  }, [recordings, entryId]);

  if (!hasAudio || !recordings) return null;

  async function handlePress() {
    if (!recordings) return;
    setPlaying(true);
    setIsMissing(false);
    await playEntryAudio(recordings, entryId, (isNotFetched) => {
      if (!recordings.isFetched || shown.current !== entryId) return;
      setIsMissing(true);
      if (isNotFetched) tellNotFetched();
    });
    // Brief highlight then reset
    setTimeout(() => setPlaying(false), 600);
  }

  const Icon = isMissing ? VolumeX : Volume2;
  return (
    <Pressable
      onPress={handlePress}
      hitSlop={8}
      className="p-1"
      accessibilityLabel={isMissing ? "Play audio, not available now" : "Play audio"}
    >
      <Icon size={size} className={playing ? "text-primary" : "text-muted-foreground"} />
    </Pressable>
  );
}
