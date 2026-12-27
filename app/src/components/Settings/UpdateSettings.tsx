import { useEffect, useState } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { setUpdateAutoCheck } from "@/services/api";
import { BuildInfoBlock, CopyBuildInfoButton } from "@/components/Help/BuildInfoBlock";
import { BuildInfoRow } from "@/components/Help/BuildInfoRow";
import { frontendLog } from "@/utils/frontendLog";
import { formatDateTime } from "@/utils/formatters";
import { Button, StatusDot, Toggle, toast } from "@/components/ui";
import { errorMessage } from "@/utils/errorMessage";
import {
  describeDevelopBuild,
  isDevelopUpdate,
} from "@/components/UpdateNotification/developUpdate";
import { AppUpdateInstallActions } from "@/components/UpdateNotification/AppUpdateInstallActions";
import {
  inAppInstallRuledOut,
  isInAppUpdate,
  manualInstallHint,
} from "@/components/UpdateNotification/installRoute";
import { AppUpdateFailureLine } from "@/components/UpdateNotification/AppUpdateFailureLine";
import { OpenUpdateDownloadsButton } from "@/components/UpdateNotification/OpenUpdateDownloadsButton";
import { UpdateFailureNotice } from "@/components/UpdateNotification/UpdateFailureNotice";
import { CHECK_FAILED_COPY } from "@/components/UpdateNotification/appUpdateError";
import { ReleaseNotes } from "@/components/UpdateNotification/ReleaseNotes";
import { ReleaseNotesToggle } from "@/components/UpdateNotification/ReleaseNotesToggle";
import { useMarkUpdatePageOnScreen } from "@/components/UpdateNotification/updatePageOnScreen";
import "./UpdateSettings.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { SettingsField } from "./SettingsField";
import { registeredDefaultState } from "./settingDefaultRules";
import { CheckForUpdatesButton } from "./CheckForUpdatesButton";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
import { useSettingsSave } from "./settingsSave";

/** Id of the page's release-notes box (the toggle's `aria-controls`). */
const NOTES_ID = "update-settings-notes";
/** The auto-check switch's label, also named in its failure toast (#9431). */
const AUTO_CHECK_LABEL = "Check for updates automatically";

interface UpdateSettingsProps {
  visibleFields?: Set<string>;
  /** Off in the Updates dialog, whose title already says "Updates" (#8409). */
  showHeading?: boolean;
  /**
   * Whether the page is on screen (a hidden Settings tab keeps it mounted).
   * While it is, the update popup stays away (#8575).
   */
  onScreen?: boolean;
}

/** "Last checked" in the same format as the build date above it (#7040). */
function formatCheckTime(iso?: string): string {
  if (!iso) return "Never";
  return formatDateTime(iso) || iso;
}

/** Settings page section for update configuration and status. */
export function UpdateSettings({
  visibleFields,
  showHeading = true,
  onScreen = true,
}: UpdateSettingsProps) {
  const updateCheckState = useAppStore((s) => s.updateCheckState);
  const updateInfo = useAppStore((s) => s.updateInfo);
  const failureReason = useAppStore((s) => s.updateCheckFailureReason);
  const clearSkippedUpdateVersion = useAppStore((s) => s.clearSkippedUpdateVersion);
  const installFailure = useAppStore((s) => s.appUpdateFailure);
  const settings = useProjectedSettings();
  const saveSettings = useSettingsSave();

  const [savingAutoCheck, setSavingAutoCheck] = useState(false);
  const [showNotes, setShowNotes] = useState(false);

  const autoCheck = settings.updates?.autoCheck ?? true;
  const lastCheckTime = settings.updates?.lastCheckTime;
  const skippedVersion = settings.updates?.skippedVersion;

  const isChecking = updateCheckState === "checking";
  const isDevelop = isDevelopUpdate(updateInfo);
  // The backend says so explicitly (#5651) — never inferred from other fields.
  const notChecked = updateInfo?.outcome === "notChecking";
  // The feed has no stable release yet (#7233): neutral, not a failure.
  const noStableRelease = updateInfo?.outcome === "noStableRelease";
  const showUpdateActions = updateCheckState === "available" && updateInfo?.available === true;
  // In place through the signed updater where it applies (#5758); otherwise
  // the downloads page.
  const inApp = showUpdateActions && isInAppUpdate(updateInfo);
  // A refused signature, or an install the backend says can't update itself,
  // leaves the downloads page as the only way on (#6898).
  const rejected = inAppInstallRuledOut(installFailure, updateInfo?.latestVersion);
  // Whenever the user has to install by hand, say why, what to do and that
  // their data is kept (#7040). A refused signature has its own line instead.
  const refusedInPlace = rejected && installFailure?.kind === "unavailable";
  const manual = showUpdateActions && updateInfo && (!inApp || refusedInPlace);
  const installHint = manual ? manualInstallHint(updateInfo) : null;
  const hasNotes = showUpdateActions && !!updateInfo?.releaseNotes?.trim();
  const notesLabel = isDevelop
    ? "What's new in this build"
    : `What's new in v${updateInfo?.latestVersion ?? ""}`;

  const show = (field: string) => !visibleFields || visibleFields.has(field);
  const statusShown = show("updateStatus");
  useMarkUpdatePageOnScreen(onScreen && statusShown);

  // Notes start folded for each offered version, as in the popup.
  useEffect(() => {
    setShowNotes(false);
  }, [updateInfo?.latestVersion]);

  /**
   * Tell the backend first, then store the choice through the shared save
   * (#9431), so "Saved" / "Not saved" shows beside the switch. A store that
   * fails puts the backend back; either failure names the setting and offers
   * Retry (#7135).
   */
  const handleAutoCheckToggle = async (enabled: boolean) => {
    const retry = () => void handleAutoCheckToggle(enabled);
    setSavingAutoCheck(true);
    try {
      try {
        await setUpdateAutoCheck(enabled);
      } catch (err) {
        frontendLog("update", `Failed to save auto-check preference: ${errorMessage(err)}`);
        // The toggle stays where it was; say why (#6898).
        toast.failure({
          title: `Couldn't save “${AUTO_CHECK_LABEL}”`,
          reason: err,
          retry,
          testId: "update-auto-check-error-toast",
        });
        return;
      }
      await saveSettings((s) => ({ ...s, updates: { ...s.updates, autoCheck: enabled } }), {
        setting: AUTO_CHECK_LABEL,
        retry,
        onFailed: () => {
          setUpdateAutoCheck(!enabled).catch((err: unknown) =>
            frontendLog("update", `Failed to restore auto-check preference: ${errorMessage(err)}`)
          );
        },
      });
    } finally {
      setSavingAutoCheck(false);
    }
  };

  const handleClearSkipped = async () => {
    await clearSkippedUpdateVersion();
  };

  if (!show("updateAutoCheck") && !statusShown) return null;

  return (
    <div className="settings-panel__category" data-testid="update-settings">
      {showHeading && <SettingsSectionHeading>Updates</SettingsSectionHeading>}

      {statusShown && (
        <div
          {...settingAnchorProps(settingAnchor("updateStatus"))}
          className="settings-panel__section"
        >
          <BuildInfoBlock
            data-testid="update-build-info"
            versionTestId="update-current-version"
            buildTestId="update-build-hash"
            buildDateTestId="update-build-date"
            showCopy={false}
          >
            {/* One label column with the build facts (#8409). */}
            <BuildInfoRow label={isDevelop ? "Latest develop build" : "Latest version"}>
              {/* The dot never stands alone: a word says what it marks (#7040). The
                  test id keeps only the value, which the system tests compare. */}
              {updateCheckState === "available" && updateInfo?.available && isDevelop ? (
                <span className="update-settings__available">
                  <StatusDot tone="notice" size="sm" className="update-indicator__dot" />
                  <span className="update-settings__available-label">New build available:</span>
                  <span data-testid="update-latest-version">
                    {describeDevelopBuild(updateInfo) || updateInfo.latestVersion}
                  </span>
                </span>
              ) : updateCheckState === "available" && updateInfo?.available ? (
                <span className="update-settings__available">
                  <StatusDot
                    tone={updateInfo.isSecurity ? "error" : "notice"}
                    size="sm"
                    className="update-indicator__dot"
                  />
                  <span className="build-info__id" data-testid="update-latest-version">
                    v{updateInfo.latestVersion}
                  </span>
                  <span
                    className="update-settings__available-label"
                    data-testid="update-latest-version-label"
                  >
                    available
                  </span>
                  {updateInfo.isSecurity && (
                    <span className="update-settings__security-badge">Security</span>
                  )}
                </span>
              ) : updateCheckState === "up-to-date" && notChecked ? (
                <span data-testid="update-latest-version">Not checked for this build</span>
              ) : updateCheckState === "up-to-date" && noStableRelease ? (
                <span data-testid="update-latest-version">No stable release yet</span>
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
            </BuildInfoRow>
            <BuildInfoRow label="Last checked">
              <span data-testid="update-last-checked">{formatCheckTime(lastCheckTime)}</span>
            </BuildInfoRow>
          </BuildInfoBlock>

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

          {/* Each in a settings row's actions, as on every page (#9434). */}
          <SettingsField
            label="Check for updates"
            hint="Look for a newer version now."
            actions={
              <>
                <CheckForUpdatesButton data-testid="update-check-now" />
                {inApp && <AppUpdateInstallActions testIdPrefix="update-install" />}
                {showUpdateActions && (
                  <OpenUpdateDownloadsButton
                    primary={!inApp || rejected}
                    develop={isDevelop}
                    data-testid="update-open-downloads"
                  />
                )}
                {hasNotes && (
                  <ReleaseNotesToggle
                    expanded={showNotes}
                    onToggle={() => setShowNotes((v) => !v)}
                    label={notesLabel}
                    controls={NOTES_ID}
                    data-testid="update-whats-new"
                  />
                )}
              </>
            }
          />
          {hasNotes && showNotes && updateInfo?.releaseNotes && (
            <div className="update-settings__notes">
              <ReleaseNotes
                id={NOTES_ID}
                notes={updateInfo.releaseNotes}
                label={notesLabel}
                data-testid="update-whats-new-notes"
              />
            </div>
          )}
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
          <SettingsField
            label="Build info"
            hint="Copy the version, build, branch and OS above, e.g. for a bug report."
            actions={<CopyBuildInfoButton data-testid="update-copy-build-info" />}
          />
        </div>
      )}

      {show("updateAutoCheck") && (
        <div className="settings-panel__section">
          {/* One toggle, not two radio cards (#5846); develop defaults it on. */}
          <SettingsField
            anchor={settingAnchor("updateAutoCheck")}
            label={AUTO_CHECK_LABEL}
            hint="On startup and every 24 hours. “Check for updates” always works."
            hintTestId="update-auto-check-hint"
            defaultState={registeredDefaultState("updateAutoCheck", settings, () => {
              // Through the same save as the switch: the backend keeps its own copy.
              if (!savingAutoCheck) void handleAutoCheckToggle(true);
            })}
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
          <SettingsField
            label="Skipped version"
            hint={`v${skippedVersion} is not offered as an update.`}
            actions={
              <Button
                variant="secondary"
                size="sm"
                onClick={handleClearSkipped}
                data-testid="update-clear-skipped"
              >
                {/* Says what clearing does: the update is offered again (#9111). */}
                Offer again
              </Button>
            }
          />
        </div>
      )}
    </div>
  );
}
