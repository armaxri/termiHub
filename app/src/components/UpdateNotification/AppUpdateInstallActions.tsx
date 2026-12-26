import { Download, RotateCcw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { Button, Progress } from "@/components/ui";
import { downloadLabel, downloadRetryable, inAppInstallRuledOut } from "./installRoute";
import { RETRY_DOWNLOAD_LABEL, downloadUpdate, restartToUpdate } from "./appUpdateActions";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./AppUpdateInstallActions.css";

/** Props for {@link AppUpdateInstallActions}. */
export interface AppUpdateInstallActionsProps {
  /** Prefix of the `data-testid`s (`<prefix>-download`, `<prefix>-restart`, …). */
  testIdPrefix: string;
}

/**
 * The in-app update actions (#5758): "Download and install", the download
 * progress, then "Restart to update". Each step needs its own click; nothing
 * installs on its own. Render only for an update whose `installMethod` is
 * `inApp` — the caller keeps "Open downloads page" next to it as the fallback.
 *
 * A failure toasts one plain sentence and the next step per kind (#6898); only
 * a dropped download offers "Retry download", and the button here then reads
 * the same (#9111). After a rejected signature the download
 * button is gone for that version: the file was refused, and the downloads page
 * is the way on. The caller shows the failure inline with
 * `AppUpdateFailureLine`.
 */
export function AppUpdateInstallActions({ testIdPrefix }: AppUpdateInstallActionsProps) {
  const install = useAppStore((s) => s.appUpdateInstall);
  const failure = useAppStore((s) => s.appUpdateFailure);
  const offeredVersion = useAppStore((s) => s.updateInfo?.latestVersion ?? null);

  const handleDownload = () => downloadUpdate(testIdPrefix);
  const handleRestart = () => restartToUpdate(testIdPrefix);

  if (install.phase === "downloading") {
    const label = downloadLabel(install.downloaded, install.total);
    return (
      <div className="app-update-install__progress" data-testid={`${testIdPrefix}-progress`}>
        <Progress
          value={install.downloaded}
          max={install.total ?? 0}
          label="Update download progress"
        />
        <span className="app-update-install__label">{label}</span>
      </div>
    );
  }

  if (install.phase === "ready" || install.phase === "restarting") {
    return (
      <Button
        variant="primary"
        size="sm"
        icon={<RotateCcw size={ICON_SIZE.xs} />}
        onClick={handleRestart}
        disabled={install.phase === "restarting"}
        data-testid={`${testIdPrefix}-restart`}
      >
        {install.phase === "restarting" ? "Restarting…" : "Restart to update"}
      </Button>
    );
  }

  // A refused signature, or an install that can't update itself, is never
  // retried from here (#6898): the downloads page is the way on.
  if (inAppInstallRuledOut(failure, offeredVersion)) return null;

  return (
    <Button
      variant="primary"
      size="sm"
      icon={<Download size={ICON_SIZE.xs} />}
      onClick={handleDownload}
      data-testid={`${testIdPrefix}-download`}
    >
      {/* After a dropped download it says what the toast's button says (#9111). */}
      {downloadRetryable(failure, offeredVersion) ? RETRY_DOWNLOAD_LABEL : "Download and install"}
    </Button>
  );
}
