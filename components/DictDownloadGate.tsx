import React, { useEffect, useState, useSyncExternalStore } from "react";
import { View, Platform, ActivityIndicator } from "react-native";
import { FullScreenGate, OpeningJiten } from "@/components/FullScreenGate";
import { LockedByTab } from "@/components/LockedByTab";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { sizeOfRest, sizeToFetch } from "@/db/dict-download";
import { useDatabase } from "@/db/provider";
import {
  EDIT_REFUSED_MESSAGE,
  isDatabaseElsewhere,
  subscribeToHandOver,
  wasEditRefused,
} from "@/db/web-lock";
import { useIsLate } from "@/hooks/useIsLate";
import { getVersionString } from "@/lib/version";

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

/** Said beforehand, as it is far more than what the button names. */
function RestToCome({ size }: { size: string | null }) {
  if (!size) return null;
  return (
    <Text className="mt-4 text-center text-xs text-muted-foreground">
      {Platform.OS === "web"
        ? `Another ${size} follows while you use Jiten.`
        : `Another ${size} follows once you are on Wi-Fi.`}
    </Text>
  );
}

const reload = () => window.location.reload();

/**
 * A slow start ends by itself, so this only stands beside it. With SQLite arriving at 20 KB a
 * second, slower than over 2G, one took 28 seconds, and 4 on a device six times as slow.
 */
const LATE_AFTER_S = 30;

function LateStart() {
  return (
    <View className="mt-6 w-full max-w-sm items-center px-6">
      <AnnouncedText className="mb-4 text-center text-sm text-muted-foreground">
        Jiten is taking unusually long to open. A part of it may not have arrived yet. It opens by
        itself if it still can. Otherwise check your connection, then tap Reload.
      </AnnouncedText>
      <Button label="Reload" variant="outline" size="sm" onPress={reload} />
    </View>
  );
}

interface DictDownloadGateProps {
  /** False while `children` is only what stands in the place of the pages. */
  arePagesReady?: boolean;
  children: React.ReactNode;
}

export function DictDownloadGate({ arePagesReady = true, children }: DictDownloadGateProps) {
  const {
    dictDb,
    isReady,
    isDownloaded,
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
  // so the pages (tabs) can mount underneath without a flash of empty black screen.
  const ready = isReady && isDownloaded && !!dictDb && arePagesReady;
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

  const hasInitError = downloadStatus.state === "error" && !downloadStatus.update;
  // Taken back from another window, and opening again.
  const isReconnecting = isDownloaded && !dictDb && !hasInitError;
  const isOpening =
    !dictDb &&
    (!isReady ||
      isReconnecting ||
      downloadStatus.state === "checking" ||
      (downloadStatus.state === "preparing" && !downloadStatus.isStoring));
  // A phone has its files with it.
  const isLate = useIsLate(Platform.OS === "web" && !elsewhere && isOpening, LATE_AFTER_S);

  if (elsewhere) return <OpenElsewhere onUseHere={takeDatabaseHere} />;

  if (!isReady) return <OpeningJiten>{isLate && <LateStart />}</OpeningJiten>;

  if (isDownloaded && dictDb) {
    return (
      <>
        {children}
        {Platform.OS === "web" && gateVisible && <OpeningJiten />}
      </>
    );
  }

  if (isReconnecting) {
    return (
      <FullScreenGate>
        <ActivityIndicator size="large" />
        <Text className="mt-4 text-muted-foreground">Reconnecting...</Text>
        {isLate && <LateStart />}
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

        {downloadStatus.state === "checking" && (
          <>
            <ActivityIndicator size="small" />
            <Text className="mt-2 text-sm text-muted-foreground">
              Checking for dictionary data...
            </Text>
            {isLate && <LateStart />}
          </>
        )}

        {downloadStatus.state === "needs-download" && (
          <>
            <Text className="text-sm text-muted-foreground text-center mb-4">
              The dictionary database needs to be downloaded before you can search.
            </Text>
            <Button
              label={`Download Dictionary (${sizeToFetch(downloadStatus.manifest)})`}
              onPress={startDownload}
            />
            <RestToCome size={sizeOfRest(downloadStatus.manifest)} />
          </>
        )}

        {downloadStatus.state === "downloading" && (
          <DownloadProgress progress={downloadStatus.progress} />
        )}

        {downloadStatus.state === "preparing" && (
          <>
            <ActivityIndicator size="small" />
            <Text className="mt-2 text-sm text-muted-foreground">Preparing dictionary...</Text>
            {isLate && <LateStart />}
          </>
        )}

        {downloadStatus.state === "error" && downloadStatus.message === "opfs-lock" && (
          <LockedByTab />
        )}

        {downloadStatus.state === "error" && downloadStatus.message !== "opfs-lock" && (
          <>
            <AnnouncedText className="text-sm text-destructive text-center mb-4">
              {downloadStatus.message}
            </AnnouncedText>
            <Button
              label="Retry"
              onPress={() => {
                // Without a connection a reload would leave the browser's own error page.
                if (downloadStatus.mustReload && navigator.onLine) reload();
                else retryManifest();
              }}
            />
            <Text className="text-xs text-muted-foreground text-center mt-4">
              Version {getVersionString()}
            </Text>
          </>
        )}
      </Card>
    </FullScreenGate>
  );
}
