import { DEFAULT_SESSION_HISTORY_LIMIT, registeredDefaultState } from "./settingDefaultRules";
import { useState, useEffect } from "react";
import { t } from "@/i18n/catalog";
import { AppSettings } from "@/types/connection";
import { resolveRestoreMode, type RestoreLastSessionMode } from "@/utils/restoreMode";
import { Select, Toggle } from "@/components/ui";
import { NetworkToolHistoryClearRow, SessionHistoryClearRow } from "./HistoryClearRows";
import { SettingsNumberInput } from "./SettingsNumberInput";
import { SettingsField } from "./SettingsField";
import type { SettingsUpdate } from "./GeneralSettings";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { settingAnchor } from "./settingsAnchors";

/** The restore-mode choices; "Ask each time" is the default. */
const RESTORE_MODE_OPTIONS = [
  { value: "never", label: "Never" },
  { value: "ask", label: "Ask each time" },
  { value: "always", label: "Always" },
];

/** Recent sessions kept while the limit is unset. */

interface SessionSettingsProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
  visibleFields?: Set<string>;
}

/**
 * Settings panel section for session lifecycle: startup restore behavior and the
 * Recent Sessions history. Split out of the former overloaded "General" category
 * so users hunting for session/restore behavior can find it in the nav. Both
 * clears are the very rows Settings ▸ Stored data renders (#8405), so the
 * action, its label and its confirmation are the same on both pages.
 */
export function SessionSettings({ settings, onChange, visibleFields }: SessionSettingsProps) {
  // The restore-mode decision now lives in `core::restore_mode` (#2200), so the
  // dropdown value is resolved asynchronously via the `restore_resolve_mode`
  // command. Seed with the explicit mode when set (the common case, no flicker);
  // the effect below then authoritatively resolves the legacy-boolean migration.
  const explicitMode = settings.restoreLastSessionMode;
  const [restoreMode, setRestoreMode] = useState<RestoreLastSessionMode>(
    explicitMode === "never" || explicitMode === "always" ? explicitMode : "ask"
  );
  useEffect(() => {
    let active = true;
    void resolveRestoreMode(settings).then((mode) => {
      if (active) setRestoreMode(mode);
    });
    return () => {
      active = false;
    };
  }, [settings]);

  const show = (field: string) => !visibleFields || visibleFields.has(field);

  return (
    <>
      {show("restoreLastSessionOnStartup") && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Startup</SettingsSectionHeading>

          <SettingsField
            anchor={settingAnchor("restoreLastSessionOnStartup")}
            label={t("restore.setting.label")}
            hint={t("restore.setting.hint")}
            help={t("restore.setting.help")}
            helpTestId="settings-restore-last-session-mode-help"
            hintTestId="settings-restore-last-session-mode-hint"
            defaultState={registeredDefaultState(
              "restoreLastSessionOnStartup",
              settings,
              // Clears the legacy boolean too, or it would resolve to "never" again.
              () =>
                onChange((prev) => ({
                  ...prev,
                  restoreLastSessionMode: undefined,
                  restoreLastSessionOnStartup: undefined,
                })),
              { options: RESTORE_MODE_OPTIONS }
            )}
          >
            <Select
              value={restoreMode}
              onChange={(value) =>
                onChange((prev) => ({
                  ...prev,
                  restoreLastSessionMode: value as "never" | "ask" | "always",
                }))
              }
              options={RESTORE_MODE_OPTIONS}
              aria-label={t("restore.setting.label")}
              data-testid="settings-restore-last-session-mode"
            />
          </SettingsField>
        </div>
      )}

      {(show("sessionHistoryEnabled") ||
        show("sessionHistoryLimit") ||
        show("showRecentSessions")) && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Session history</SettingsSectionHeading>

          {show("sessionHistoryEnabled") && (
            <SettingsField
              anchor={settingAnchor("sessionHistoryEnabled")}
              label="Auto-save sessions to history"
              hint="Record each session you open. Passwords are never stored."
              help="Recorded sessions can be reconnected from the Recent Sessions panel."
              helpTestId="settings-session-history-enabled-help"
              hintTestId="settings-session-history-enabled-hint"
              defaultState={registeredDefaultState("sessionHistoryEnabled", settings, () =>
                onChange((prev) => ({ ...prev, sessionHistoryEnabled: undefined }))
              )}
            >
              <Toggle
                checked={settings.sessionHistoryEnabled ?? true}
                onCheckedChange={(checked) =>
                  onChange((prev) => ({ ...prev, sessionHistoryEnabled: checked }))
                }
                data-testid="settings-session-history-enabled"
              />
            </SettingsField>
          )}

          {show("sessionHistoryLimit") && (
            <SettingsField
              anchor={settingAnchor("sessionHistoryLimit")}
              label="Session history limit"
              hint="Recent sessions to keep (10–500)."
              help="When the limit is reached, the least recently used unpinned entry is removed."
              helpTestId="settings-session-history-limit-help"
              hintTestId="settings-session-history-limit-hint"
              defaultState={registeredDefaultState("sessionHistoryLimit", settings, () =>
                onChange((prev) => ({ ...prev, sessionHistoryLimit: undefined }))
              )}
            >
              <SettingsNumberInput
                unit="sessions"
                value={settings.sessionHistoryLimit ?? DEFAULT_SESSION_HISTORY_LIMIT}
                onValueChange={(value) =>
                  onChange((prev) => ({
                    ...prev,
                    sessionHistoryLimit: value === "" ? undefined : value,
                  }))
                }
                min={10}
                max={500}
                data-testid="settings-session-history-limit"
              />
            </SettingsField>
          )}

          {show("showRecentSessions") && (
            <SettingsField
              anchor={settingAnchor("showRecentSessions")}
              label="Show recent sessions panel"
              hint="Show the Recent Sessions sidebar panel and its activity-bar icon."
              defaultState={registeredDefaultState("showRecentSessions", settings, () =>
                onChange((prev) => ({ ...prev, showRecentSessions: undefined }))
              )}
            >
              <Toggle
                checked={settings.showRecentSessions ?? true}
                onCheckedChange={(checked) =>
                  onChange((prev) => ({ ...prev, showRecentSessions: checked }))
                }
                data-testid="settings-show-recent-sessions"
              />
            </SettingsField>
          )}

          {show("sessionHistoryEnabled") && (
            <SessionHistoryClearRow testId="settings-clear-session-history" />
          )}
        </div>
      )}

      {show("networkToolHistoryEnabled") && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Network tool history</SettingsSectionHeading>

          <SettingsField
            anchor={settingAnchor("networkToolHistoryEnabled")}
            label="Record network tool history"
            hint="Keep finished network tool runs and HTTP monitor checks on this computer."
            help={
              <>
                Ping, traceroute, port scan, ping sweep, DNS, open-ports and Wake-on-LAN runs can be
                revisited, re-run and exported from each tool&apos;s History section, and each HTTP
                monitor&apos;s chart survives a stop or restart. Results can contain hostnames and
                IP addresses. The newest 50 runs per tool are kept for up to 30 days, and the newest
                1,000 checks per monitor for up to 7 days.
              </>
            }
            helpTestId="settings-network-tool-history-help"
            hintTestId="settings-network-tool-history-hint"
            defaultState={registeredDefaultState("networkToolHistoryEnabled", settings, () =>
              onChange((prev) => ({ ...prev, networkToolHistoryEnabled: undefined }))
            )}
          >
            <Toggle
              checked={settings.networkToolHistoryEnabled ?? true}
              onCheckedChange={(checked) =>
                onChange((prev) => ({ ...prev, networkToolHistoryEnabled: checked }))
              }
              data-testid="settings-network-tool-history-enabled"
            />
          </SettingsField>

          <NetworkToolHistoryClearRow testId="settings-clear-network-tool-history" />
        </div>
      )}
    </>
  );
}
