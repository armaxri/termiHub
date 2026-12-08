import { Download, RotateCw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { Button, Progress, toast } from "@/components/ui";
import { downloadLabel } from "./installRoute";
import { describeAppUpdateError, toAppUpdateError } from "./appUpdateError";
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
 * a dropped download offers "Retry". After a rejected signature the download
 * button is gone for that version: the file was refused, and the downloads page
 * is the way on. The caller shows the failure inline with
 * `AppUpdateFailureLine`.
 */
export function AppUpdateInstallActions({ testIdPrefix }: AppUpdateInstallActionsProps) {
  const install = useAppStore((s) => s.appUpdateInstall);
  const downloadAppUpdate = useAppStore((s) => s.downloadAppUpdate);
  const restartToInstallUpdate = useAppStore((s) => s.restartToInstallUpdate);
  const failure = useAppStore((s) => s.appUpdateFailure);
  const offeredVersion = useAppStore((s) => s.updateInfo?.latestVersion ?? null);

  const reportFailure = (err: unknown, fallback: "network" | "install") => {
    const { kind } = toAppUpdateError(err, fallback);
    const copy = describeAppUpdateError(kind);
    toast.error(copy.title, {
      description: `${copy.summary} ${copy.nextStep}`,
      testId: `${testIdPrefix}-error-toast`,
      action: copy.retryable
        ? { label: "Retry", onClick: () => void handleDownload(), testId: `${testIdPrefix}-retry` }
        : undefined,
    });
  };

  async function handleDownload() {
    try {
      await downloadAppUpdate();
      // toast-policy: background — the download finished in the background
      toast.success("Update downloaded and verified. Restart to finish.");
    } catch (err) {
      reportFailure(err, "network");
    }
  }

  const handleRestart = async () => {
    try {
      await restartToInstallUpdate();
    } catch (err) {
      reportFailure(err, "install");
    }
  };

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
        icon={<RotateCw size={ICON_SIZE.xs} />}
        onClick={handleRestart}
        disabled={install.phase === "restarting"}
        title="termiHub restarts on the new version; open sessions are closed."
        data-testid={`${testIdPrefix}-restart`}
      >
        {install.phase === "restarting" ? "Restarting…" : "Restart to update"}
      </Button>
    );
  }

  // A refused signature is never retried from here (#6898).
  if (failure?.kind === "signature" && failure.version === offeredVersion) return null;

  return (
    <Button
      variant="primary"
      size="sm"
      icon={<Download size={ICON_SIZE.xs} />}
      onClick={handleDownload}
      data-testid={`${testIdPrefix}-download`}
    >
      Download and install
    </Button>
  );
}
