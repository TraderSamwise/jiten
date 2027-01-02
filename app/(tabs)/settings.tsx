import React, { useEffect, useState } from "react";
import { Platform, ScrollView, useWindowDimensions, View } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { useAtom } from "jotai";
import { useRouter } from "expo-router";
import { alert, confirm } from "@/lib/confirm";
import { countOf } from "@/lib/describe-count";
import { Pressable } from "@/components/ui/pressable";
import { SwitchRow } from "@/components/ui/switch-row";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { MissingFilesNote } from "@/components/MissingFilesNote";
import { SmallDictionaryNote } from "@/components/SmallDictionaryNote";
import { PitchAccent } from "@/components/PitchAccent";
import { hydrateUserStores } from "@/lib/hydrate-user-stores";
import { useFeature } from "@/stores/flags";
import {
  themeAtom,
  showRomajiAtom,
  showPitchAccentAtom,
  showPitchAccentTypeAtom,
  dayResetHourAtom,
  type ThemePreference,
} from "@/stores/settings";
import { getVersionString } from "@/lib/version";
import { useAccountDeletion, useAuth, useUser } from "@/lib/auth";
import { endSession } from "@/lib/end-session";
import { reasonOf } from "@/lib/reason-of";
import { env } from "@/lib/env";
import { useSync } from "@/db/sync-provider";
import { getAudioVersion } from "@/db/dict-download";
import { resetDictionary } from "@/lib/reset-dictionary";
import { reloadApp } from "@/lib/restart-app";
import { useDatabase } from "@/db/provider";
import { DictUpdateOffer } from "@/components/DictUpdateOffer";
import { AiSettingsCard } from "@/components/AiConsent";
import { CreditsCard } from "@/components/CreditsCard";
import { DeleteAccountModal } from "@/components/DeleteAccountModal";
import { DeleteDataModal } from "@/components/DeleteDataModal";
import { PageLinks } from "@/components/PageLinks";
import { HardSyncModal } from "@/components/HardSyncModal";
import { useUserDb } from "@/db/user-provider";
import {
  describeFailedImport,
  describeUnread,
  importBackup,
  type ImportResult,
} from "@/lib/data-backup";
import { makeBackupFile } from "@/lib/backup-file";
import { withPickedFile } from "@/lib/file-transfer";
import { ProgressBar } from "@/components/ProgressBar";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { formatDownloadedDataDebugLines } from "@/lib/settings-debug";
import { useIsTablet, useSidePadding } from "@/lib/use-container-width";
import { cn } from "@/lib/utils";

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const HAS_AUTH = !!env.CLERK_PUBLISHABLE_KEY;

interface AccountCardProps {
  isImporting: boolean;
  isExporting: boolean;
  /** Undefined while nothing can be deleted. */
  onDelete?: () => void;
}

function AccountCard({ isImporting, isExporting, onDelete }: AccountCardProps) {
  const { isSignedIn, signOut, getToken } = useAuth();
  const { user } = useUser();
  const router = useRouter();
  const [isLeaving, setIsLeaving] = useState(false);

  async function leave() {
    setIsLeaving(true);
    await endSession({ getToken, signOut }).catch((err) => alert("Not signed out", reasonOf(err)));
    setIsLeaving(false);
  }

  if (!isSignedIn) {
    return (
      <Card className="mb-4">
        <CardTitle className="text-base">Account</CardTitle>
        <Separator className="my-2" />
        <Text className="text-sm text-muted-foreground mb-3">
          Sign in to sync your devices and to use AI features.
        </Text>
        <View className="flex-row gap-2">
          <Button
            variant="default"
            size="sm"
            label="Sign In"
            onPress={() => router.push("/sign-in")}
            className="flex-1"
          />
          <Button
            variant="outline"
            size="sm"
            label="Sign Up"
            onPress={() => router.push("/sign-up")}
            className="flex-1"
          />
        </View>
      </Card>
    );
  }

  return (
    <Card className="mb-4">
      <CardTitle className="text-base">Account</CardTitle>
      <Separator className="my-2" />
      <Text className="text-sm text-foreground mb-1">
        {user?.primaryEmailAddress?.emailAddress ?? user?.id ?? "Signed in"}
      </Text>
      <Button
        variant="outline"
        size="sm"
        label={isLeaving ? "Signing out..." : "Sign Out"}
        // The restore would go on, but nobody would hear how it went.
        disabled={isImporting || isLeaving}
        onPress={leave}
      />
      {onDelete && (
        <Button
          variant="destructive"
          size="sm"
          label="Delete Account"
          // The export may be the copy that the user wants to keep.
          disabled={isImporting || isExporting || isLeaving}
          onPress={onDelete}
          className="mt-2"
        />
      )}
    </Card>
  );
}

export default function SettingsScreen() {
  const side = useSidePadding("page", "px-4");
  const isTablet = useIsTablet();
  /** Too large for three words beside each other on a phone. */
  const isTextLarge = useWindowDimensions().fontScale > 1.6 && !isTablet;
  const [activeTheme, setActiveTheme] = useAtom(themeAtom);
  const [showRomaji, setShowRomaji] = useAtom(showRomajiAtom);
  const [showPitchAccent, setShowPitchAccent] = useAtom(showPitchAccentAtom);
  const [showPitchAccentType, setShowPitchAccentType] = useAtom(showPitchAccentTypeAtom);
  const [dayResetHour, setDayResetHour] = useAtom(dayResetHourAtom);
  const [isUpdating, setIsUpdating] = useState(false);
  const [showDeleteAccountModal, setShowDeleteAccountModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showHardSyncModal, setShowHardSyncModal] = useState(false);
  const { isSignedIn } = useAuth();
  const accountDeletion = useAccountDeletion();
  const { syncStatus, lastError, triggerSync, withoutSync } = useSync();
  const {
    dictDb,
    audioDb,
    deleteAudioFile,
    strokesDb,
    extendedDb,
    optionalDataSource,
    isDownloaded,
    backgroundStatus,
  } = useDatabase();
  const userDb = useUserDb();
  const [exportStatus, setExportStatus] = useState<"idle" | "exporting" | "done" | "error">("idle");
  const hasRtk = useFeature("rtk");
  /** For what a restore says of the tables: the course is restored without being named. */
  const isNamed = (table: string) => hasRtk || !table.includes("course_progress");
  const [importStatus, setImportStatus] = useState<"idle" | "importing" | "done" | "error">("idle");
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [importProgress, setImportProgress] = useState(0);
  const [importLabel, setImportLabel] = useState("");
  const [downloadDebug, setDownloadDebug] = useState<{
    dictVersion: string | null;
    dictFormat: string | null;
    fullDict: boolean;
    audioVersion: string | null;
    extendedVersion: string | null;
    strokesVersion: string | null;
  }>({
    dictVersion: null,
    dictFormat: null,
    fullDict: false,
    audioVersion: null,
    extendedVersion: null,
    strokesVersion: null,
  });

  useEffect(() => {
    let cancelled = false;

    Promise.all([
      AsyncStorage.multiGet([
        "dict-db-version",
        "dict-db-format",
        "dict-db-full",
        "ext-db-version",
        "strokes-db-version",
      ]),
      getAudioVersion(),
    ]).then(([entries, audioVersion]) => {
      if (cancelled) return;
      const values = Object.fromEntries(entries);
      setDownloadDebug({
        dictVersion: values["dict-db-version"] ?? null,
        dictFormat: values["dict-db-format"] ?? null,
        fullDict: values["dict-db-full"] === "true",
        audioVersion: audioVersion === null ? null : String(audioVersion),
        extendedVersion: values["ext-db-version"] ?? null,
        strokesVersion: values["strokes-db-version"] ?? null,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [isDownloaded, audioDb, extendedDb, strokesDb, backgroundStatus]);

  function handleThemeChange(theme: ThemePreference) {
    setActiveTheme(theme);
  }

  async function handleCheckForUpdates() {
    if (Platform.OS === "web") {
      alert("Not available", "OTA updates are only available on native builds.");
      return;
    }
    if (__DEV__) {
      alert("Development mode", "Update checking is disabled in development mode.");
      return;
    }

    setIsUpdating(true);
    try {
      const Updates = await import("expo-updates");
      const update = await Updates.checkForUpdateAsync();

      if (update.isAvailable) {
        alert("Update found", "Downloading update...");
        await Updates.fetchUpdateAsync();
        alert("Update downloaded", "App will restart to apply the update.");
        setTimeout(async () => {
          try {
            await reloadApp();
          } catch {
            alert("Restart failed", "Please restart the app manually.");
          }
        }, 1000);
      } else {
        const updateId = Updates.updateId || "embedded";
        alert(
          "Up to date",
          `No updates available.\n\nVersion: ${getVersionString()}\nUpdate ID: ${updateId}`,
        );
      }
    } catch (e: unknown) {
      alert("Update check failed", e instanceof Error ? e.message : String(e));
    } finally {
      setIsUpdating(false);
    }
  }

  const pitchExamples: { label: string; desc: string; reading: string; pitch: number }[] = [
    { label: "Heiban (flat)", desc: "LH...H — pitch stays high", reading: "さくら", pitch: 0 },
    {
      label: "Atamadaka (head high)",
      desc: "HLL... — drops after first mora",
      reading: "いのち",
      pitch: 1,
    },
    {
      label: "Nakadaka (middle drop)",
      desc: "LH...HL — drops mid-word",
      reading: "たまご",
      pitch: 2,
    },
    {
      label: "Odaka (tail drop)",
      desc: "LHH...H↓ — drops after last mora",
      reading: "おとこ",
      pitch: 3,
    },
  ];

  const [showsData, setShowsData] = useState(false);
  const downloadedDataDebugLines = formatDownloadedDataDebugLines({
    isDownloaded,
    dictLoaded: !!dictDb,
    audioLoaded: !!audioDb,
    extendedLoaded: !!extendedDb,
    strokesLoaded: !!strokesDb,
    optionalDataSource,
    downloadDebug,
    backgroundStatus,
  });

  return (
    <ScrollView
      className="flex-1 bg-background pt-4"
      contentContainerStyle={{ paddingHorizontal: side }}
    >
      <Card className="mb-4">
        <CardTitle>Jiten</CardTitle>
        <CardDescription>Japanese-English Dictionary</CardDescription>
        <PageLinks className="mt-3" />
      </Card>

      {HAS_AUTH && (
        <AccountCard
          isImporting={importStatus === "importing"}
          isExporting={exportStatus === "exporting"}
          onDelete={accountDeletion && (() => setShowDeleteAccountModal(true))}
        />
      )}

      <Card className="mb-4">
        <CardTitle className="text-base">Theme</CardTitle>
        <Separator className="my-2" />
        <View className={cn("gap-2", !isTextLarge && "flex-row")}>
          {THEME_OPTIONS.map((opt) => {
            const active = activeTheme === opt.value;
            return (
              <Button
                key={opt.value}
                variant={active ? "default" : "outline"}
                size="sm"
                label={opt.label}
                onPress={() => handleThemeChange(opt.value)}
                selected={active}
                className={isTextLarge ? undefined : "flex-1"}
              />
            );
          })}
        </View>
      </Card>

      <Card className="mb-4">
        <CardTitle className="text-base">Display</CardTitle>
        <Separator className="my-2" />
        <SwitchRow
          label="Show Romaji"
          value={showRomaji}
          onValueChange={setShowRomaji}
          className="py-2"
        />
        <SwitchRow
          label="Show Pitch Accent"
          value={showPitchAccent}
          onValueChange={setShowPitchAccent}
          className="py-2"
        />
        <SwitchRow
          label="Show Pitch Accent Type"
          value={showPitchAccentType}
          onValueChange={setShowPitchAccentType}
          className="py-2"
        />
      </Card>

      <Card className="mb-4">
        <CardTitle className="text-base">Study</CardTitle>
        <Separator className="my-2" />
        <Text className="text-sm text-foreground mb-1">Day Reset Time</Text>
        <Text className="text-xs text-muted-foreground mb-2">
          When your study day resets. Affects which cards are due today, streaks, stats, and review
          marks.
        </Text>
        <View className="flex-row items-center gap-3">
          <Pressable
            className="min-w-8 min-h-8 items-center justify-center rounded border border-border"
            onPress={() => setDayResetHour(Math.max(0, dayResetHour - 1))}
            accessibilityLabel="Earlier reset time"
          >
            <Text className="text-foreground text-base">-</Text>
          </Pressable>
          <Text className="text-sm text-foreground min-w-[72px] text-center">
            {dayResetHour === 0 ? "12:00 AM" : `${dayResetHour}:00 AM`}
          </Text>
          <Pressable
            className="min-w-8 min-h-8 items-center justify-center rounded border border-border"
            onPress={() => setDayResetHour(Math.min(6, dayResetHour + 1))}
            accessibilityLabel="Later reset time"
          >
            <Text className="text-foreground text-base">+</Text>
          </Pressable>
        </View>
      </Card>

      {HAS_AUTH && isSignedIn && <AiSettingsCard />}

      <DictUpdateOffer />

      <Card className="mb-4">
        <CardTitle className="text-base">Updates</CardTitle>
        <Separator className="my-2" />
        <Text className="text-sm text-muted-foreground mb-2">{getVersionString()}</Text>
        {Platform.OS !== "web" && (
          <Button
            variant="outline"
            size="sm"
            label={isUpdating ? "Checking..." : "Check for Updates"}
            onPress={handleCheckForUpdates}
            disabled={isUpdating}
          />
        )}
      </Card>

      <Card className="mb-4">
        <CardTitle className="text-base">Pitch Accent Guide</CardTitle>
        <Separator className="my-2" />
        <Text className="text-sm text-muted-foreground mb-3">
          The line above kana shows pitch patterns. High = high pitch, low = low pitch. The number
          in brackets is the downstep position (mora where pitch drops).
        </Text>
        {pitchExamples.map((ex) => (
          <View key={ex.label} className="mb-3">
            <Text className="text-sm font-medium text-foreground">{ex.label}</Text>
            <Text className="text-xs text-muted-foreground mb-1">{ex.desc}</Text>
            <PitchAccent accent={{ reading: ex.reading, pitchNumber: ex.pitch }} forceShow />
          </View>
        ))}
      </Card>

      <CreditsCard />

      <Card className="mb-4">
        <CardTitle className="text-base">Spaced Repetition</CardTitle>
        <Separator className="my-2" />
        <Text className="text-sm text-muted-foreground">
          With FSRS or Simple SRS, flashcards that you know well come back later and later, and
          those that you miss come back soon. Choose one of them in the flashcard settings of a
          list. FSRS stands for Free Spaced Repetition Scheduler.
        </Text>
      </Card>

      <Card className="mb-4">
        <CardTitle className="text-base">Data</CardTitle>
        <Separator className="my-2" />
        {isSignedIn && (
          <>
            <Button
              variant="outline"
              size="sm"
              label={syncStatus === "syncing" ? "Syncing..." : "Sync Now"}
              onPress={() => triggerSync(true)}
              disabled={syncStatus === "syncing" || syncStatus === "disabled"}
              className="mb-2"
            />
            {lastError && (
              <Text className="mb-2 text-sm text-destructive">Last sync failed: {lastError}</Text>
            )}
            <Button
              variant="outline"
              size="sm"
              label="Hard Sync"
              disabled={importStatus === "importing"}
              onPress={() => setShowHardSyncModal(true)}
              className="mb-2"
            />
          </>
        )}
        {userDb && (
          <>
            <Button
              variant="outline"
              size="sm"
              label={
                exportStatus === "exporting"
                  ? "Exporting..."
                  : exportStatus === "done"
                    ? "Exported!"
                    : "Export Data"
              }
              disabled={exportStatus === "exporting"}
              onPress={async () => {
                setExportStatus("exporting");
                try {
                  const backup = await makeBackupFile(userDb);
                  await backup.share();
                  setExportStatus("done");
                  setTimeout(() => setExportStatus("idle"), 2000);
                  if (backup.unread.length > 0) {
                    alert("Partial export", `Could not be read: ${describeUnread(backup)}.`);
                  }
                } catch (err) {
                  setExportStatus("error");
                  alert("Export failed", err instanceof Error ? err.message : String(err));
                  setTimeout(() => setExportStatus("idle"), 2000);
                }
              }}
              className="mb-2"
            />
            <Button
              variant="outline"
              size="sm"
              label={
                importStatus === "importing"
                  ? "Importing..."
                  : importStatus === "done"
                    ? `Imported ${countOf(importResult?.totalRows ?? 0, "row")}`
                    : "Import Data"
              }
              disabled={importStatus === "importing"}
              onPress={async () => {
                try {
                  const pickerResult = await DocumentPicker.getDocumentAsync({
                    type: ["application/json"],
                    copyToCacheDirectory: true,
                  });

                  if (pickerResult.canceled || pickerResult.assets.length === 0) return;

                  const asset = pickerResult.assets[0];

                  setImportStatus("importing");
                  setImportProgress(0);
                  setImportLabel(syncStatus === "disabled" ? "" : "Syncing first...");

                  // First hear what other devices did. The restore checks for
                  // itself whether this worked, so its result does not matter.
                  await triggerSync(true);
                  const result = await withoutSync(() =>
                    withPickedFile(asset, (file) =>
                      importBackup(userDb, file, (pct, label) => {
                        setImportProgress(pct);
                        setImportLabel(label);
                      }),
                    ),
                  );
                  setImportResult(result);
                  setImportStatus("done");
                  // All is stored, so what fails from here on is not the import.
                  await hydrateUserStores(userDb).catch((err) =>
                    console.warn("could not show what was imported:", err),
                  );
                  triggerSync();
                  if (result.refusedRows > 0 || result.failed.length > 0) {
                    const failed = result.failed.map((f) => f.table).join(", ");
                    alert(
                      "Partial import",
                      `Imported ${countOf(result.succeeded.length, "table")} (${countOf(result.totalRows, "row")}).\nLeft out, as they could not be restored: ${countOf(result.refusedRows, "row")}${failed && `\nFailed: ${failed}`}`,
                    );
                  }
                } catch (err) {
                  setImportStatus("error");
                  alert("Import failed", describeFailedImport(err));
                  setTimeout(() => setImportStatus("idle"), 2000);
                }
              }}
              className="mb-2"
            />
            {importStatus === "importing" && (
              <View className="mb-2">
                <ProgressBar percent={importProgress} />
                {!!importLabel && isNamed(importLabel) && (
                  <Text className="text-xs text-muted-foreground mt-1">{importLabel}</Text>
                )}
              </View>
            )}
            {importStatus === "done" && importResult && (
              <Text className="text-xs text-muted-foreground mb-2">
                {importResult.succeeded.length > 0 &&
                  `Restored: ${importResult.succeeded.filter(isNamed).join(", ")}`}
                {importResult.keptRows > 0 &&
                  `\nKept as they are, already the same or newer here: ${countOf(importResult.keptRows, "row")}`}
                {importResult.recoveredLists.length > 0 &&
                  `\nOnly the words were in the file, so the list has a new name: ${importResult.recoveredLists.join(", ")}`}
                {importResult.failed.length > 0 &&
                  `\nFailed: ${importResult.failed.map((f) => f.table).join(", ")}`}
                {importResult.skipped.filter(isNamed).length > 0 &&
                  `\nSkipped (empty): ${importResult.skipped.filter(isNamed).join(", ")}`}
              </Text>
            )}
          </>
        )}
        {deleteAudioFile && (
          <>
            <Text className="mb-2 text-sm text-muted-foreground">
              Recordings of words are fetched as you play them now. The file with all of them, about
              190 MB, is still here. Without it, words that you have not played need a connection.
            </Text>
            <Button
              variant="outline"
              size="sm"
              label="Delete the Recordings File"
              onPress={async () => {
                const isSure = await confirm(
                  "Delete the recordings file?",
                  "Each recording is fetched again when you play its word, and stays then.",
                );
                if (!isSure) return;
                await deleteAudioFile().catch((err) =>
                  alert("Not deleted", err instanceof Error ? err.message : String(err)),
                );
              }}
              className="mb-2"
            />
          </>
        )}
        <Button
          variant="outline"
          size="sm"
          label="Reset Dictionary"
          onPress={async () => {
            const proceed = await confirm(
              "Reset Dictionary?",
              "This deletes the dictionary on this device. Jiten then starts again and offers the download. Your lists, books and progress are not affected.",
            );
            if (!proceed) return;
            await resetDictionary();
          }}
          className="mb-2"
        />
        <Button
          variant="destructive"
          size="sm"
          label="Delete Data"
          disabled={importStatus === "importing"}
          onPress={() => setShowDeleteModal(true)}
        />
      </Card>

      <HardSyncModal visible={showHardSyncModal} onClose={() => setShowHardSyncModal(false)} />

      <DeleteDataModal visible={showDeleteModal} onClose={() => setShowDeleteModal(false)} />

      {accountDeletion && (
        <DeleteAccountModal
          visible={showDeleteAccountModal}
          onClose={() => setShowDeleteAccountModal(false)}
          accountDeletion={accountDeletion}
        />
      )}

      <View className="items-center pt-4 pb-8 border-t border-border mt-auto">
        <View className="mb-3 w-full items-center">
          <View className="mb-4">
            <SmallDictionaryNote />
          </View>
          <MissingFilesNote />
        </View>
        {/* What support may ask for, out of the way of everybody else. */}
        <Pressable
          onPress={() => setShowsData((shown) => !shown)}
          aria-expanded={showsData}
          className="min-h-11 justify-center px-4"
        >
          <Text className="text-xs font-medium text-muted-foreground">
            Version {getVersionString()}
          </Text>
        </Pressable>
        {showsData && (
          <View className="items-center">
            <Text className="text-[10px] font-semibold text-muted-foreground">Downloaded Data</Text>
            {downloadedDataDebugLines.map((line, index) => (
              <Text
                key={line}
                className={`text-[10px] text-muted-foreground${index === 0 ? " mt-1" : ""}${line.startsWith("Jobs:") ? " text-center" : ""}`}
              >
                {line}
              </Text>
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}
