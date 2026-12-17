import { useState, useEffect, useCallback } from "react";
import { t } from "@/i18n/catalog";
import { AppSettings } from "@/types/connection";
import { useAppStore } from "@/store/appStore";
import { resolveRestoreMode, type RestoreLastSessionMode } from "@/utils/restoreMode";
import { Button, InlineStatus, Select, Toggle } from "@/components/ui";
import { ClearSessionHistoryDialog } from "@/components/RecentSessionsSidebar/ClearSessionHistoryDialog";
import { ClearNetworkToolHistoryDialog } from "@/components/NetworkTools/ClearNetworkToolHistoryDialog";
import { SettingsNumberInput } from "./SettingsNumberInput";
import { SettingsField } from "./SettingsField";
import { selectDefault, switchDefault } from "./settingDefault";
import type { SettingsUpdate } from "./GeneralSettings";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

/** The result of a clear action, shown in place beside its button (#6810). */
interface ClearResult {
  kind: "success" | "error";
  message: string;
}

/** The restore-mode choices; "Ask each time" is the default. */
const RESTORE_MODE_OPTIONS = [
  { value: "never", label: "Never" },
  { value: "ask", label: "Ask each time" },
  { value: "always", label: "Always" },
];

/** Recent sessions kept while the limit is unset. */
const DEFAULT_SESSION_HISTORY_LIMIT = 50;

interface SessionSettingsProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
  visibleFields?: Set<string>;
}

/**
 * Settings panel section for session lifecycle: startup restore behavior and the
 * Recent Sessions history. Split out of the former overloaded "General" category
 * so users hunting for session/restore behavior can find it in the nav.
 */
export function SessionSettings({ settings, onChange, visibleFields }: SessionSettingsProps) {
  const historyCount = useAppStore((s) => s.sessionHistory.length);
  // Both clears ask first through the same dialogs as their sidebar
  // counterparts (#6810), and report the result beside the button.
  const [confirmSessionClear, setConfirmSessionClear] = useState(false);
  const [confirmNetworkClear, setConfirmNetworkClear] = useState(false);
  const [sessionClearResult, setSessionClearResult] = useState<ClearResult | null>(null);
  const [networkClearResult, setNetworkClearResult] = useState<ClearResult | null>(null);
  const closeSessionConfirm = useCallback(() => setConfirmSessionClear(false), []);
  const closeNetworkConfirm = useCallback(() => setConfirmNetworkClear(false), []);
  const onSessionCleared = useCallback(
    () => setSessionClearResult({ kind: "success", message: "Session history cleared" }),
    []
  );
  const onSessionClearError = useCallback(
    (message: string) =>
      setSessionClearResult({ kind: "error", message: `Couldn't clear the history: ${message}` }),
    []
  );
  const onNetworkCleared = useCallback(
    () => setNetworkClearResult({ kind: "success", message: "Network tool history cleared" }),
    []
  );
  const onNetworkClearError = useCallback(
    (message: string) =>
      setNetworkClearResult({ kind: "error", message: `Couldn't clear the history: ${message}` }),
    []
  );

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
            label={t("restore.setting.label")}
            hint={t("restore.setting.hint")}
            help={t("restore.setting.help")}
            helpTestId="settings-restore-last-session-mode-help"
            hintTestId="settings-restore-last-session-mode-hint"
            defaultState={selectDefault(restoreMode, "ask", RESTORE_MODE_OPTIONS, () =>
              // Clears the legacy boolean too, or it would resolve to "never" again.
              onChange((prev) => ({
                ...prev,
                restoreLastSessionMode: undefined,
                restoreLastSessionOnStartup: undefined,
              }))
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
              label="Auto-save sessions to history"
              hint="Record each session you open. Passwords are never stored."
              help="Recorded sessions can be reconnected from the Recent Sessions panel."
              helpTestId="settings-session-history-enabled-help"
              hintTestId="settings-session-history-enabled-hint"
              defaultState={switchDefault(settings.sessionHistoryEnabled, true, () =>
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
              label="Session history limit"
              hint="Recent sessions to keep (10–500)."
              help="When the limit is reached, the least recently used unpinned entry is removed."
              helpTestId="settings-session-history-limit-help"
              hintTestId="settings-session-history-limit-hint"
              defaultState={{
                isDefault:
                  settings.sessionHistoryLimit === undefined ||
                  settings.sessionHistoryLimit === DEFAULT_SESSION_HISTORY_LIMIT,
                onReset: () => onChange((prev) => ({ ...prev, sessionHistoryLimit: undefined })),
                defaultText: String(DEFAULT_SESSION_HISTORY_LIMIT),
              }}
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
              label="Show recent sessions panel"
              hint="Show the Recent Sessions sidebar panel and its activity-bar icon."
              defaultState={switchDefault(settings.showRecentSessions, true, () =>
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
            <SettingsField
              label="Clear session history"
              layout="inline"
              hint="Remove all recorded sessions, including pinned entries."
            >
              <div className="settings-form__action-row" role="group">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={historyCount === 0}
                  data-testid="settings-clear-session-history"
                  onClick={() => {
                    setSessionClearResult(null);
                    setConfirmSessionClear(true);
                  }}
                >
                  Clear all history
                </Button>
                <InlineStatus
                  kind={sessionClearResult?.kind ?? "success"}
                  message={sessionClearResult?.message ?? null}
                  testId="settings-clear-session-history-status"
                />
                <ClearSessionHistoryDialog
                  open={confirmSessionClear}
                  onClose={closeSessionConfirm}
                  onCleared={onSessionCleared}
                  onError={onSessionClearError}
                />
              </div>
            </SettingsField>
          )}
        </div>
      )}

      {show("networkToolHistoryEnabled") && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Network tool history</SettingsSectionHeading>

          <SettingsField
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
            defaultState={switchDefault(settings.networkToolHistoryEnabled, true, () =>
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

          <SettingsField
            label="Clear network tool history"
            layout="inline"
            hint="Remove every recorded network tool run and HTTP monitor check."
          >
            <div className="settings-form__action-row" role="group">
              <Button
                variant="secondary"
                size="sm"
                data-testid="settings-clear-network-tool-history"
                onClick={() => {
                  setNetworkClearResult(null);
                  setConfirmNetworkClear(true);
                }}
              >
                Clear network tool history
              </Button>
              <InlineStatus
                kind={networkClearResult?.kind ?? "success"}
                message={networkClearResult?.message ?? null}
                testId="settings-clear-network-tool-history-status"
              />
              <ClearNetworkToolHistoryDialog
                open={confirmNetworkClear}
                testIdBase="settings-clear-network-tool-history-confirm"
                onClose={closeNetworkConfirm}
                onCleared={onNetworkCleared}
                onError={onNetworkClearError}
              />
            </div>
          </SettingsField>
        </div>
      )}
    </>
  );
}
