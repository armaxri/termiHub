import { useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { setUpdateAutoCheck } from "@/services/api";
import { useAppInfo } from "@/hooks/useAppInfo";
import { frontendLog } from "@/utils/frontendLog";
import { safeOpenExternal } from "@/utils/safeOpenExternal";
import { resolveUiLocale } from "@/utils/locale";
import { formatBuildDate } from "@/utils/formatters";
import { Button, Spinner, StatusDot, Toggle, Tooltip, toast } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import {
  capitalize,
  describeDevelopBuild,
  isDevelopUpdate,
} from "@/components/UpdateNotification/developUpdate";
import { AppUpdateInstallActions } from "@/components/UpdateNotification/AppUpdateInstallActions";
import { isInAppUpdate, releasePageHint } from "@/components/UpdateNotification/installRoute";
import { AppUpdateFailureLine } from "@/components/UpdateNotification/AppUpdateFailureLine";
import { UpdateFailureNotice } from "@/components/UpdateNotification/UpdateFailureNotice";
import { CHECK_FAILED_COPY } from "@/components/UpdateNotification/appUpdateError";
import "./UpdateSettings.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { SettingsField } from "./SettingsField";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface UpdateSettingsProps {
  visibleFields?: Set<string>;
}

function formatCheckTime(iso?: string): string {
  if (!iso) return "Never";
  try {
    return new Date(iso).toLocaleString(resolveUiLocale());
  } catch {
    return iso;
  }
}

/** Settings page section for update configuration and status. */
export function UpdateSettings({ visibleFields }: UpdateSettingsProps) {
  const updateCheckState = useAppStore((s) => s.updateCheckState);
  const updateInfo = useAppStore((s) => s.updateInfo);
  const failureReason = useAppStore((s) => s.updateCheckFailureReason);
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const clearSkippedUpdateVersion = useAppStore((s) => s.clearSkippedUpdateVersion);
  const installFailure = useAppStore((s) => s.appUpdateFailure);
  const settings = useProjectedSettings();
  const updateSettings = useAppStore((s) => s.updateSettings);

  const [savingAutoCheck, setSavingAutoCheck] = useState(false);
  const appInfo = useAppInfo();
  // Commit time of this build (#5652); empty when unknown or unparseable, which
  // hides the row rather than rendering "Invalid Date".
  const buildDate = formatBuildDate(appInfo?.buildCommitTime);

  const autoCheck = settings.updates?.autoCheck ?? true;
  const lastCheckTime = settings.updates?.lastCheckTime;
  const skippedVersion = settings.updates?.skippedVersion;

  const isChecking = updateCheckState === "checking";
  const isDevelop = isDevelopUpdate(updateInfo);
  // The backend says so explicitly (#5651) — never inferred from other fields.
  const notChecked = updateInfo?.outcome === "notChecking";
  const showUpdateActions = updateCheckState === "available" && updateInfo?.available === true;
  // In place through the signed updater where it applies (#5758); otherwise
  // the downloads page, with a hint when the reason is worth knowing.
  const inApp = showUpdateActions && isInAppUpdate(updateInfo);
  const installHint = showUpdateActions ? releasePageHint(updateInfo?.releasePageReason) : null;
  // A refused signature leaves the downloads page as the only way on (#6898).
  const rejected =
    installFailure?.kind === "signature" && installFailure.version === updateInfo?.latestVersion;

  const show = (field: string) => !visibleFields || visibleFields.has(field);

  const handleAutoCheckToggle = async (enabled: boolean) => {
    setSavingAutoCheck(true);
    try {
      await setUpdateAutoCheck(enabled);
      const newSettings = {
        ...settings,
        updates: { ...settings.updates, autoCheck: enabled },
      };
      await updateSettings(newSettings);
    } catch (err) {
      const reason = errorMessage(err);
      frontendLog("update", `Failed to save auto-check preference: ${reason}`);
      // The toggle stays where it was; say why (#6898).
      toast.failure({
        title: "Couldn't save the automatic update check setting",
        reason: err,
        testId: "update-auto-check-error-toast",
      });
    } finally {
      setSavingAutoCheck(false);
    }
  };

  const handleOpenDownloads = async () => {
    if (!updateInfo?.releaseUrl) return;
    try {
      const opened = await safeOpenExternal(updateInfo.releaseUrl);
      if (!opened) {
        throw new Error("Could not open the downloads page in your browser.");
      }
    } catch (err) {
      frontendLog("update", `Failed to open release URL: ${errorMessage(err)}`);
      throw err;
    }
  };

  // The single home for build info now that the per-page footer is gone (#5561):
  // one click copies version and commit for a bug report.
  const handleCopyBuildInfo = async () => {
    if (!appInfo) return;
    // The copied text keeps the raw UTC commit time: unambiguous in a bug report
    // whatever the reader's locale or time zone (#5652).
    const commitTime = buildDate && appInfo.buildCommitTime;
    const build = commitTime ? `${appInfo.gitHash}, commit time ${commitTime}` : appInfo.gitHash;
    const text = `termiHub v${appInfo.version}${appInfo.isDev ? " [DEV]" : ""} (${build})`;
    try {
      // Tauri clipboard plugin: navigator.clipboard rejects on macOS/WKWebView
      // when the window is not focused (#4327).
      await writeText(text);
      // toast-policy: no-in-place-surface — the build info is on the clipboard
      toast.success("Build info copied to clipboard");
    } catch (err) {
      const message = errorMessage(err);
      frontendLog("update", `Failed to copy build info: ${message}`);
      toast.failure({ title: "Couldn't copy build info", reason: err });
      throw err;
    }
  };

  const handleClearSkipped = async () => {
    await clearSkippedUpdateVersion();
  };

  if (!show("updateAutoCheck") && !show("updateStatus")) return null;

  return (
    <div className="settings-panel__category" data-testid="update-settings">
      <SettingsSectionHeading>Updates</SettingsSectionHeading>

      {show("updateStatus") && (
        <div className="settings-panel__section">
          <div className="update-settings__info-table">
            <div className="update-settings__row">
              <span className="update-settings__label">Current version</span>
              <span data-testid="update-current-version">
                {appInfo ? `v${appInfo.version}` : "—"}
              </span>
            </div>
            <div className="update-settings__row">
              <span className="update-settings__label">Build</span>
              <span
                className="update-settings__build-hash"
                data-testid="update-build-hash"
                title="Git commit hash"
              >
                {appInfo ? appInfo.gitHash : "—"}
              </span>
              {appInfo && (
                <Tooltip content="Copy version and build">
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    icon={<Copy size={ICON_SIZE.xs} />}
                    onClick={handleCopyBuildInfo}
                    aria-label="Copy version and build"
                    data-testid="update-copy-build-info"
                  />
                </Tooltip>
              )}
            </div>
            {buildDate && (
              <div className="update-settings__row">
                <span className="update-settings__label">Build date</span>
                <span data-testid="update-build-date" title="Commit time of this build">
                  {buildDate}
                </span>
              </div>
            )}

            <div className="update-settings__row">
              <span className="update-settings__label">
                {isDevelop ? "Latest develop build" : "Latest version"}
              </span>
              <span>
                {updateCheckState === "available" && updateInfo?.available && isDevelop ? (
                  <span className="update-settings__available" data-testid="update-latest-version">
                    <StatusDot tone="notice" size="sm" className="update-indicator__dot" />
                    {capitalize(describeDevelopBuild(updateInfo))}
                  </span>
                ) : updateCheckState === "available" && updateInfo?.available ? (
                  <span className="update-settings__available" data-testid="update-latest-version">
                    <StatusDot
                      tone={updateInfo.isSecurity ? "error" : "notice"}
                      size="sm"
                      className="update-indicator__dot"
                    />
                    v{updateInfo.latestVersion}
                    {updateInfo.isSecurity && (
                      <span className="update-settings__security-badge">Security</span>
                    )}
                  </span>
                ) : updateCheckState === "up-to-date" && notChecked ? (
                  <span data-testid="update-latest-version">Not checked for this build</span>
                ) : updateCheckState === "up-to-date" && lastCheckTime ? (
                  <span className="update-settings__up-to-date" data-testid="update-latest-version">
                    Up to date
                  </span>
                ) : updateCheckState === "error" ? (
                  <span className="update-settings__error" data-testid="update-latest-version">
                    Check failed
                  </span>
                ) : isChecking ? (
                  <span data-testid="update-latest-version">Checking…</span>
                ) : (
                  // "Up to date" is only claimed after a completed, timestamped
                  // check (#5615); before that the page says so honestly.
                  <span data-testid="update-latest-version">
                    {lastCheckTime ? "Not checked since launch" : "Not checked yet"}
                  </span>
                )}
              </span>
            </div>

            <div className="update-settings__row">
              <span className="update-settings__label">Last checked</span>
              <span data-testid="update-last-checked">{formatCheckTime(lastCheckTime)}</span>
            </div>
          </div>

          {updateCheckState === "error" && (
            // The reason in place, never only in a tooltip (#6898).
            <div className="update-settings__failure">
              <UpdateFailureNotice
                summary={CHECK_FAILED_COPY.summary}
                nextStep={CHECK_FAILED_COPY.nextStep}
                details={failureReason}
                testId="update-check-error"
              />
            </div>
          )}

          <div className="update-settings__actions">
            <Button
              variant="secondary"
              size="sm"
              icon={
                isChecking ? <Spinner size="xs" label={null} /> : <RefreshCw size={ICON_SIZE.xs} />
              }
              onClick={() => checkForUpdates(true)}
              disabled={isChecking}
              data-testid="update-check-now"
            >
              {isChecking ? "Checking…" : "Check now"}
            </Button>
            {inApp && <AppUpdateInstallActions testIdPrefix="update-install" />}
            {showUpdateActions && (
              <Button
                variant={inApp && !rejected ? "secondary" : "primary"}
                size="sm"
                onClick={handleOpenDownloads}
                data-testid="update-open-downloads"
              >
                {isDevelop ? "Open download page" : "Open downloads page"}
              </Button>
            )}
          </div>
          {inApp && updateInfo && (
            <div className="update-settings__failure">
              <AppUpdateFailureLine
                version={updateInfo.latestVersion}
                testId="update-install-error"
              />
            </div>
          )}
          {installHint && (
            <p className="update-settings__install-hint" data-testid="update-install-hint">
              {installHint}
            </p>
          )}
        </div>
      )}

      {show("updateAutoCheck") && (
        <div className="settings-panel__section">
          {/* One toggle, not two radio cards (#5846); develop defaults it on. */}
          <SettingsField
            label="Check for updates automatically"
            hint="On startup and every 24 hours. “Check now” always works."
            hintTestId="update-auto-check-hint"
          >
            <Toggle
              checked={autoCheck}
              onCheckedChange={(checked) => {
                if (!savingAutoCheck) void handleAutoCheckToggle(checked);
              }}
              disabled={savingAutoCheck}
              data-testid="update-auto-check"
            />
          </SettingsField>
        </div>
      )}

      {skippedVersion && (
        <div className="settings-panel__section">
          <div className="update-settings__row">
            <span className="update-settings__label">Skipped version</span>
            <span className="update-settings__skipped-row">
              v{skippedVersion}
              <Button
                variant="secondary"
                size="sm"
                onClick={handleClearSkipped}
                data-testid="update-clear-skipped"
              >
                Clear
              </Button>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
