import { useState, useEffect } from "react";
import { X, Shield, ScrollText } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { Button, StatusDot, TOAST_AVOID_PROPS, toast } from "@/components/ui";
import { useDesktopVersion } from "@/hooks/useAppInfo";
import { frontendLog } from "@/utils/frontendLog";
import { safeOpenExternal } from "@/utils/safeOpenExternal";
import { errorMessage } from "@/utils/errorMessage";
import { showUndoToast } from "@/utils/undoableDelete";
import {
  DEVELOP_UPDATE_TITLE,
  capitalize,
  describeDevelopBuild,
  isDevelopUpdate,
} from "./developUpdate";
import { AppUpdateInstallActions } from "./AppUpdateInstallActions";
import { AppUpdateFailureLine } from "./AppUpdateFailureLine";
import { inAppInstallRuledOut, isInAppUpdate } from "./installRoute";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./UpdateNotification.css";

/**
 * Non-blocking update notification popup.
 *
 * Shown once when a new version is detected.  Security updates omit the
 * "Skip This Version" action.  The status-bar dot remains visible after
 * dismiss so the user can always revisit the popup by clicking the version
 * chip.
 *
 * Develop-branch builds get develop wording (#5023): the newer build's date and
 * commit, and a button that opens its download page.
 *
 * Where the signed in-app updater applies (#5758), "Download and install" and
 * then "Restart to update" come first; each needs its own click.
 */
export function UpdateNotification() {
  const updateInfo = useAppStore((s) => s.updateInfo);
  const updateNotificationDismissed = useAppStore((s) => s.updateNotificationDismissed);
  const dismissUpdateNotification = useAppStore((s) => s.dismissUpdateNotification);
  const skipUpdate = useAppStore((s) => s.skipUpdate);
  const undoSkipUpdate = useAppStore((s) => s.undoSkipUpdate);
  const failure = useAppStore((s) => s.appUpdateFailure);
  const settings = useProjectedSettings();

  const [showNotes, setShowNotes] = useState(false);
  const runningVersion = useDesktopVersion();

  // Reset "what's new" panel whenever the detected version changes.
  useEffect(() => {
    setShowNotes(false);
  }, [updateInfo?.latestVersion]);

  const visible = updateInfo?.available === true && !updateNotificationDismissed;

  if (!visible || !updateInfo) return null;

  const isSecurity = updateInfo.isSecurity;
  const isDevelop = isDevelopUpdate(updateInfo);
  const inApp = isInAppUpdate(updateInfo);
  // A refused signature, or an install that can't update itself, leaves the
  // downloads page as the only way on (#6898).
  const rejected = inAppInstallRuledOut(failure, updateInfo.latestVersion);
  const skippedVersion = settings.updates?.skippedVersion;
  // For non-security updates: don't show the popup if the user already
  // skipped this exact version (the dot still appears).
  if (!isSecurity && skippedVersion === updateInfo.latestVersion) return null;

  const handleOpenDownloads = async () => {
    let opened = false;
    try {
      opened = await safeOpenExternal(updateInfo.releaseUrl);
    } catch (err) {
      frontendLog("update", `Failed to open release URL: ${errorMessage(err)}`);
      throw new Error("Could not open the downloads page in your browser.");
    }
    if (!opened) {
      throw new Error("Could not open the downloads page in your browser.");
    }
    dismissUpdateNotification();
  };

  const handleSkip = async () => {
    await skipUpdate();
    // The popup is gone and the chip turns neutral: offer the way back (#6899).
    showUndoToast(isDevelop ? "Skipped this build" : `Skipped v${updateInfo.latestVersion}`, {
      testId: "update-skip-toast",
      onUndo: () => {
        undoSkipUpdate().catch((err: unknown) =>
          toast.failure({ title: "Couldn't undo the skip", reason: err })
        );
      },
    });
  };

  return (
    <div
      className={`update-notification ${isSecurity ? "update-notification--security" : ""}`}
      role="alertdialog"
      aria-labelledby="update-notification-title"
      data-testid="update-notification"
      // A failure toast must never cover the popup's actions (#6898).
      {...TOAST_AVOID_PROPS}
    >
      <div className="update-notification__header">
        <div className="update-notification__title-row">
          {isSecurity ? (
            <Shield
              size={ICON_SIZE.sm}
              className="update-notification__icon update-notification__icon--security"
            />
          ) : (
            <StatusDot tone="notice" />
          )}
          <span id="update-notification-title" className="update-notification__title">
            {isDevelop
              ? DEVELOP_UPDATE_TITLE
              : isSecurity
                ? `Security update: termiHub v${updateInfo.latestVersion}`
                : `termiHub v${updateInfo.latestVersion} is available`}
          </span>
        </div>
        <button
          className="update-notification__close"
          onClick={dismissUpdateNotification}
          aria-label="Dismiss update notification"
          data-testid="update-notification-close"
        >
          <X size={ICON_SIZE.sm} />
        </button>
      </div>

      <div className="update-notification__body">
        {isDevelop ? (
          <p className="update-notification__message" data-testid="update-notification-develop">
            {capitalize(describeDevelopBuild(updateInfo))}
          </p>
        ) : isSecurity ? (
          <p className="update-notification__message">
            This release addresses a security vulnerability. Updating is strongly recommended.
          </p>
        ) : (
          <p className="update-notification__message">
            {runningVersion ? `You are running v${runningVersion}` : "A newer version is available"}
          </p>
        )}

        {showNotes && updateInfo.releaseNotes && (
          <div className="update-notification__notes" data-testid="update-notification-notes">
            <pre className="update-notification__notes-body">{updateInfo.releaseNotes}</pre>
          </div>
        )}

        {inApp && (
          <div className="update-notification__failure">
            <AppUpdateFailureLine
              version={updateInfo.latestVersion}
              testId="update-notification-install-error"
            />
          </div>
        )}
      </div>

      <div className="update-notification__actions">
        {updateInfo.releaseNotes && (
          <Button
            variant="ghost"
            size="sm"
            icon={<ScrollText size={ICON_SIZE.xs} />}
            onClick={() => setShowNotes((v) => !v)}
            data-testid="update-notification-whats-new"
          >
            {showNotes ? "Hide" : "What's new"}
          </Button>
        )}
        {inApp && <AppUpdateInstallActions testIdPrefix="update-notification-install" />}
        <Button
          variant={inApp && !rejected ? "secondary" : "primary"}
          size="sm"
          onClick={handleOpenDownloads}
          data-testid="update-notification-open-downloads"
        >
          {isDevelop ? "Open download page" : "Open downloads page"}
        </Button>
        {!isSecurity && (
          <Button
            variant="ghost"
            size="sm"
            onClick={handleSkip}
            data-testid="update-notification-skip"
          >
            {isDevelop ? "Skip this build" : "Skip this version"}
          </Button>
        )}
      </div>
    </div>
  );
}
