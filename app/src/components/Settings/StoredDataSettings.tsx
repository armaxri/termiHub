import { useCallback, useEffect } from "react";
import { useAppStore } from "@/store/appStore";
import { useNetworkToolHistoryStore } from "@/store/networkToolHistoryStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { rdpTrustForget, rdpTrustList, sshTrustForget, sshTrustList } from "@/services/api";
import { ClearSessionHistoryDialog } from "@/components/RecentSessionsSidebar/ClearSessionHistoryDialog";
import { ClearNetworkToolHistoryDialog } from "@/components/NetworkTools/ClearNetworkToolHistoryDialog";
import type { AppSettings } from "@/types/connection";
import type { SettingsUpdate } from "./GeneralSettings";
import { countOf } from "./storedData";
import { DataLocationRow } from "./DataLocationRow";
import { ResetSettingsRow } from "./ResetSettingsRow";
import { SavedPasswordsRow } from "./SavedPasswordsRow";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { StoredDataConfirm } from "./StoredDataConfirm";
import { StoredDataRow } from "./StoredDataRow";
import { TrustStoreRow } from "./TrustStoreRow";

interface StoredDataSettingsProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
  visibleFields?: Set<string>;
}

/**
 * Settings ▸ Stored data (#6814): one place that lists what termiHub keeps on
 * this computer, how much of it, and one action each to remove it, plus
 * "Reset all settings to defaults". Each action asks first, naming what goes,
 * and shows its result in place. The pages that own each kind keep their own
 * controls; the rows reuse the same dialogs and commands.
 */
export function StoredDataSettings({ settings, onChange, visibleFields }: StoredDataSettingsProps) {
  const history = useAppStore((s) => s.sessionHistory);
  const clearSkippedUpdateVersion = useAppStore((s) => s.clearSkippedUpdateVersion);
  const experimental = useProjectedSettings().experimentalFeaturesEnabled === true;
  const runs = useNetworkToolHistoryStore((s) => s.runs);
  const runsLoaded = useNetworkToolHistoryStore((s) => s.loaded);
  const loadRuns = useNetworkToolHistoryStore((s) => s.load);

  useEffect(() => {
    if (!runsLoaded) void loadRuns();
  }, [runsLoaded, loadRuns]);

  const allowlist = settings.workspaceImportAllowlist ?? [];
  const skippedVersion = settings.updates?.skippedVersion ?? null;
  const pinned = history.filter((e) => e.pinned).length;

  const revokeImports = useCallback(async () => {
    onChange((prev) => ({ ...prev, workspaceImportAllowlist: [] }));
  }, [onChange]);

  const show = (field: string) => !visibleFields || visibleFields.has(field);

  return (
    <>
      {show("storedData") && (
        <div className="settings-panel__category" data-testid="stored-data-settings">
          <SettingsSectionHeading>Stored data</SettingsSectionHeading>
          <p className="settings-panel__description">
            What termiHub keeps on this computer, and one way to remove each kind. Removing asks
            first and cannot be undone.
          </p>

          <DataLocationRow />

          <StoredDataRow
            label="Session history"
            hint={
              history.length === 0
                ? "No recorded sessions."
                : `${countOf(history.length, "recorded session")}, ${pinned} pinned.`
            }
            actionLabel="Clear"
            disabled={history.length === 0}
            successMessage="Session history cleared"
            testId="stored-data-session-history"
            renderDialog={(control) => <ClearSessionHistoryDialog {...control} />}
          />

          <StoredDataRow
            label="Network tool history"
            hint={`${countOf(runs.length, "recorded run")}, plus each HTTP monitor's checks.`}
            actionLabel="Clear"
            successMessage="Network tool history cleared"
            testId="stored-data-network-history"
            renderDialog={(control) => (
              <ClearNetworkToolHistoryDialog
                {...control}
                testIdBase="stored-data-network-history-confirm"
              />
            )}
          />

          <TrustStoreRow
            label="Remembered SSH host keys"
            itemNoun="host key"
            list={sshTrustList}
            forget={sshTrustForget}
            testId="stored-data-ssh-host-keys"
          />

          {/* RDP is gated off with the other graphical types (#5365). */}
          {experimental && (
            <TrustStoreRow
              label="Remembered RDP certificates"
              itemNoun="certificate"
              list={rdpTrustList}
              forget={rdpTrustForget}
              testId="stored-data-rdp-certificates"
            />
          )}

          <StoredDataRow
            label="Imported workspace confirmations"
            hint={
              allowlist.length === 0
                ? "No imported commands or connections are confirmed."
                : `${countOf(allowlist.length, "imported item")} confirmed on this machine.`
            }
            actionLabel="Revoke all"
            disabled={allowlist.length === 0}
            successMessage="Confirmations revoked"
            testId="stored-data-imported-confirmations"
            renderDialog={(control) => (
              <StoredDataConfirm
                {...control}
                title="Revoke all imported workspace confirmations?"
                message={
                  `All ${countOf(allowlist.length, "confirmed imported item")} will wait for ` +
                  "confirmation again the next time a workspace launches."
                }
                confirmLabel="Revoke all"
                run={revokeImports}
                testIdBase="stored-data-imported-confirmations-confirm"
              />
            )}
          />

          <SavedPasswordsRow />

          <StoredDataRow
            label="Skipped update"
            hint={skippedVersion ? `Version ${skippedVersion} is skipped.` : "No skipped update."}
            actionLabel="Clear"
            disabled={!skippedVersion}
            successMessage="Skipped update cleared"
            testId="stored-data-skipped-update"
            renderDialog={(control) => (
              <StoredDataConfirm
                {...control}
                title="Clear the skipped update?"
                message={`termiHub offers version ${skippedVersion ?? ""} again on its next update check.`}
                confirmLabel="Clear skipped update"
                run={clearSkippedUpdateVersion}
                testIdBase="stored-data-skipped-update-confirm"
              />
            )}
          />
        </div>
      )}

      {show("resetAllSettings") && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Reset</SettingsSectionHeading>
          <ResetSettingsRow onChange={onChange} />
        </div>
      )}
    </>
  );
}
