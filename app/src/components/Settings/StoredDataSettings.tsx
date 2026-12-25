import { useCallback } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { rdpTrustForget, rdpTrustList, sshTrustForget, sshTrustList } from "@/services/api";
import type { AppSettings } from "@/types/connection";
import type { SettingsUpdate } from "./GeneralSettings";
import { CLEAR_ACTION_LABELS } from "./clearActionLabels";
import { countOf } from "./storedData";
import { DataLocationRow } from "./DataLocationRow";
import { NetworkToolHistoryClearRow, SessionHistoryClearRow } from "./HistoryClearRows";
import { ResetSettingsRow } from "./ResetSettingsRow";
import { SavedPasswordsRow } from "./SavedPasswordsRow";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { StoredDataConfirm } from "./StoredDataConfirm";
import { StoredDataRow } from "./StoredDataRow";
import { TrustStoreRow } from "./TrustStoreRow";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";

/** The block's own entry and each row's registry id, as a search gates them (#8451). */
const STORED_DATA_ROWS = [
  "storedData",
  "storedDataLocation",
  "storedDataSessionHistory",
  "storedDataNetworkHistory",
  "storedDataSshHostKeys",
  "storedDataRdpCertificates",
  "storedDataImportedConfirmations",
  "storedDataSavedPasswords",
  "storedDataSkippedUpdate",
];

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
 * controls; the rows reuse the same dialogs and commands, and the history rows
 * are the very rows Settings ▸ Sessions renders (#8405).
 */
export function StoredDataSettings({ settings, onChange, visibleFields }: StoredDataSettingsProps) {
  const clearSkippedUpdateVersion = useAppStore((s) => s.clearSkippedUpdateVersion);
  const experimental = useProjectedSettings().experimentalFeaturesEnabled === true;
  const allowlist = settings.workspaceImportAllowlist ?? [];
  const skippedVersion = settings.updates?.skippedVersion ?? null;

  const revokeImports = useCallback(async () => {
    onChange((prev) => ({ ...prev, workspaceImportAllowlist: [] }));
  }, [onChange]);

  const show = (field: string) => !visibleFields || visibleFields.has(field);
  // A search names single rows (#8451): the block shows only those, unless it
  // names the block itself ("stored data"), which shows every row.
  const whole = show("storedData");
  const anyRow = STORED_DATA_ROWS.some(show);

  return (
    <>
      {anyRow && (
        <div
          {...settingAnchorProps(settingAnchor("storedData"))}
          className="settings-panel__category"
          data-testid="stored-data-settings"
        >
          <SettingsSectionHeading>Stored data</SettingsSectionHeading>
          <p className="settings-panel__description">
            What termiHub keeps on this computer, and one way to remove each kind. Removing asks
            first and cannot be undone.
          </p>

          {(whole || show("storedDataLocation")) && (
            <DataLocationRow anchor={settingAnchor("storedDataLocation")} />
          )}

          {(whole || show("storedDataSessionHistory")) && (
            <SessionHistoryClearRow
              testId="stored-data-session-history"
              anchor={settingAnchor("storedDataSessionHistory")}
            />
          )}

          {(whole || show("storedDataNetworkHistory")) && (
            <NetworkToolHistoryClearRow
              testId="stored-data-network-history"
              anchor={settingAnchor("storedDataNetworkHistory")}
            />
          )}

          {(whole || show("storedDataSshHostKeys")) && (
            <TrustStoreRow
              label="Remembered SSH host keys"
              itemNoun="host key"
              actionLabel={CLEAR_ACTION_LABELS.sshHostKeys}
              list={sshTrustList}
              forget={sshTrustForget}
              testId="stored-data-ssh-host-keys"
              anchor={settingAnchor("storedDataSshHostKeys")}
            />
          )}

          {/* RDP is gated off with the other graphical types (#5365). */}
          {experimental && (whole || show("storedDataRdpCertificates")) && (
            <TrustStoreRow
              label="Remembered RDP certificates"
              itemNoun="certificate"
              actionLabel={CLEAR_ACTION_LABELS.rdpCertificates}
              list={rdpTrustList}
              forget={rdpTrustForget}
              testId="stored-data-rdp-certificates"
              anchor={settingAnchor("storedDataRdpCertificates")}
            />
          )}

          {(whole || show("storedDataImportedConfirmations")) && (
            <StoredDataRow
              label="Imported workspace confirmations"
              hint={
                allowlist.length === 0
                  ? "No imported commands or connections are confirmed."
                  : `${countOf(allowlist.length, "imported item")} confirmed on this machine.`
              }
              actionLabel={CLEAR_ACTION_LABELS.importedConfirmations}
              disabled={allowlist.length === 0}
              successMessage="Confirmations revoked"
              testId="stored-data-imported-confirmations"
              anchor={settingAnchor("storedDataImportedConfirmations")}
              renderDialog={(control) => (
                <StoredDataConfirm
                  {...control}
                  title="Revoke all imported workspace confirmations?"
                  message={
                    `All ${countOf(allowlist.length, "confirmed imported item")} will wait for ` +
                    "confirmation again the next time a workspace launches."
                  }
                  confirmLabel={CLEAR_ACTION_LABELS.importedConfirmations}
                  run={revokeImports}
                  testIdBase="stored-data-imported-confirmations-confirm"
                />
              )}
            />
          )}

          {(whole || show("storedDataSavedPasswords")) && (
            <SavedPasswordsRow anchor={settingAnchor("storedDataSavedPasswords")} />
          )}

          {(whole || show("storedDataSkippedUpdate")) && (
            <StoredDataRow
              label="Skipped update"
              hint={skippedVersion ? `Version ${skippedVersion} is skipped.` : "No skipped update."}
              actionLabel={CLEAR_ACTION_LABELS.skippedUpdate}
              disabled={!skippedVersion}
              successMessage="Skipped update cleared"
              testId="stored-data-skipped-update"
              anchor={settingAnchor("storedDataSkippedUpdate")}
              renderDialog={(control) => (
                <StoredDataConfirm
                  {...control}
                  title="Clear the skipped update?"
                  message={`termiHub offers version ${skippedVersion ?? ""} again on its next update check.`}
                  confirmLabel={CLEAR_ACTION_LABELS.skippedUpdate}
                  run={clearSkippedUpdateVersion}
                  testIdBase="stored-data-skipped-update-confirm"
                />
              )}
            />
          )}
        </div>
      )}

      {show("resetAllSettings") && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Reset</SettingsSectionHeading>
          <ResetSettingsRow onChange={onChange} anchor={settingAnchor("resetAllSettings")} />
        </div>
      )}
    </>
  );
}
