import React, { useEffect, useState, useSyncExternalStore } from "react";
import { View, Platform, ActivityIndicator } from "react-native";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { sizeToFetch } from "@/db/dict-download";
import { useDatabase } from "@/db/provider";
import {
  EDIT_REFUSED_MESSAGE,
  isDatabaseElsewhere,
  subscribeToHandOver,
  wasEditRefused,
} from "@/db/web-lock";
import { getVersionString, getVersionCode } from "@/lib/version";

/** On web, gate screens render inside the 960px container but need to
 *  break out to fill the full viewport (no navbar backdrop is mounted). */
function FullScreenGate({ children }: { children: React.ReactNode }) {
  if (Platform.OS !== "web") {
    return <View className="flex-1 items-center justify-center bg-background">{children}</View>;
  }
  return (
    <View
      style={{
        position: "fixed" as any,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        display: "flex" as any,
        alignItems: "center",
        justifyContent: "center",
      }}
      className="bg-background"
    >
      {children}
    </View>
  );
}

/** Another visible window has the databases, so this one waits to be told. */
function OpenElsewhere({ onUseHere }: { onUseHere: () => void }) {
  const editRefused = useSyncExternalStore(subscribeToHandOver, wasEditRefused, wasEditRefused);
  return (
    <FullScreenGate>
      <Card className="w-full max-w-sm items-center p-6 mx-6">
        <Text className="text-4xl mb-2">辞典</Text>
        <Text className="text-xl font-semibold text-foreground mb-1">Jiten</Text>
        <Text className="text-sm text-foreground text-center mb-2">
          Jiten is open in another window.
        </Text>
        {editRefused && (
          <AnnouncedText className="text-sm text-destructive text-center mb-2">
            {EDIT_REFUSED_MESSAGE}
          </AnnouncedText>
        )}
        <Text className="text-sm text-muted-foreground text-center mb-4">
          Only one window can use it at a time. To go on in this one, tap Use Jiten here.
        </Text>
        <Button label="Use Jiten here" onPress={onUseHere} />
      </Card>
    </FullScreenGate>
  );
}

/** iOS waits for the connection by itself and tells nobody, so the bar would only stand still. */
const SILENCE_MS = 15_000;

function DownloadProgress({ progress }: { progress: number }) {
  const [isSilent, setIsSilent] = useState(false);
  useEffect(() => {
    setIsSilent(false);
    const timer = setTimeout(() => setIsSilent(true), SILENCE_MS);
    return () => clearTimeout(timer);
  }, [progress]);

  const percent = `${Math.round(progress * 100)}%`;
  return (
    <>
      <View className="w-full h-2 bg-secondary rounded-full mb-2 overflow-hidden">
        <View
          className="h-full bg-primary rounded-full"
          style={{ width: percent as `${number}%` }}
        />
      </View>
      <Text className="text-sm text-muted-foreground">{`Downloading... ${percent}`}</Text>
      {isSilent && (
        <AnnouncedText className="mt-2 text-sm text-muted-foreground text-center">
          {`Nothing has arrived for a while. Check your connection.${
            Platform.OS === "ios" ? " The download goes on by itself once it is back." : ""
          }`}
        </AnnouncedText>
      )}
    </>
  );
}

export function DictDownloadGate({ children }: { children: React.ReactNode }) {
  const {
    dictDb,
    isReady,
    isDownloaded,
    isDictOutdated,
    downloadStatus,
    startDownload,
    retryManifest,
    takeDatabaseHere,
  } = useDatabase();
  const elsewhere = useSyncExternalStore(
    subscribeToHandOver,
    isDatabaseElsewhere,
    isDatabaseElsewhere,
  );

  // On web, keep the gate overlay visible for one extra frame after the DB is ready
  // so children (tabs) can mount underneath without a flash of empty black screen.
  const ready = isReady && isDownloaded && !!dictDb;
  const [gateVisible, setGateVisible] = useState(true);
  useEffect(() => {
    if (!ready) {
      setGateVisible(true);
      return;
    }
    // Let children render one frame under the overlay, then drop it
    const raf = requestAnimationFrame(() => setGateVisible(false));
    return () => cancelAnimationFrame(raf);
  }, [ready]);

  if (elsewhere) return <OpenElsewhere onUseHere={takeDatabaseHere} />;

  if (!isReady) {
    return (
      <FullScreenGate>
        <ActivityIndicator size="large" />
        <Text className="mt-4 text-muted-foreground">Loading dictionary...</Text>
      </FullScreenGate>
    );
  }

  if (isDownloaded && dictDb) {
    return (
      <>
        {children}
        {Platform.OS === "web" && gateVisible && (
          <FullScreenGate>
            <ActivityIndicator size="large" />
            <Text className="mt-4 text-muted-foreground">Preparing dictionary...</Text>
          </FullScreenGate>
        )}
      </>
    );
  }

  const hasInitError = downloadStatus.state === "error" && !downloadStatus.update;

  // Taken back from another window, and opening again.
  if (isDownloaded && !dictDb && !hasInitError) {
    return (
      <FullScreenGate>
        <ActivityIndicator size="large" />
        <Text className="mt-4 text-muted-foreground">Reconnecting...</Text>
      </FullScreenGate>
    );
  }

  return (
    <FullScreenGate>
      <Card className="w-full max-w-sm items-center p-6 mx-6">
        <Text className="text-4xl mb-2">辞典</Text>
        <Text className="text-xl font-semibold text-foreground mb-1">Jiten</Text>
        <Text className="text-sm text-muted-foreground text-center mb-6">
          Japanese dictionary, reader, and flashcards
        </Text>
        {isDictOutdated && (
          <Text className="text-sm text-foreground text-center mb-4">
            This version of Jiten needs a newer dictionary than the one on this device. Your lists,
            books and progress are kept.
          </Text>
        )}

        {downloadStatus.state === "checking" && (
          <>
            <ActivityIndicator size="small" />
            <Text className="mt-2 text-sm text-muted-foreground">
              Checking for dictionary data...
            </Text>
          </>
        )}

        {downloadStatus.state === "needs-download" && (
          <>
            {!isDictOutdated && (
              <Text className="text-sm text-muted-foreground text-center mb-4">
                The dictionary database needs to be downloaded before you can search.
              </Text>
            )}
            <Button
              label={`Download Dictionary (${sizeToFetch(downloadStatus.manifest)})`}
              onPress={startDownload}
            />
          </>
        )}

        {downloadStatus.state === "downloading" && (
          <DownloadProgress progress={downloadStatus.progress} />
        )}

        {downloadStatus.state === "preparing" && (
          <>
            <ActivityIndicator size="small" />
            <Text className="mt-2 text-sm text-muted-foreground">Preparing dictionary...</Text>
          </>
        )}

        {downloadStatus.state === "error" && downloadStatus.message === "opfs-lock" && (
          <>
            <AnnouncedText className="text-sm text-destructive text-center mb-2">
              The database is locked by another tab.
            </AnnouncedText>
            <Text className="text-sm text-muted-foreground text-center mb-4">
              Close any other Jiten tabs, then tap Retry. If that doesn't work, close all tabs and
              reopen.
            </Text>
            <Button label="Retry" onPress={() => window.location.reload()} />
          </>
        )}

        {downloadStatus.state === "error" && downloadStatus.message !== "opfs-lock" && (
          <>
            <AnnouncedText className="text-sm text-destructive text-center mb-4">
              {downloadStatus.message}
            </AnnouncedText>
            <Button label="Retry" onPress={retryManifest} />
            <Text className="text-xs text-muted-foreground text-center mt-4">
              {getVersionString()} ({getVersionCode()})
            </Text>
          </>
        )}
      </Card>
    </FullScreenGate>
  );
}
