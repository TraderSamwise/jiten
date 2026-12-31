import React, { useEffect, useState } from "react";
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
  /** The last tap could not fetch it. Said in words only once, so the button shows it each time. */
  const [isMissing, setIsMissing] = useState(false);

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
    await playEntryAudio(recordings, entryId, () => {
      setIsMissing(true);
      tellNotFetched();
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
      accessibilityLabel={
        isMissing ? "Play audio, not available without a connection" : "Play audio"
      }
    >
      <Icon size={size} className={playing ? "text-primary" : "text-muted-foreground"} />
    </Pressable>
  );
}
