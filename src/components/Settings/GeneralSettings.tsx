import { useCallback, useState, useEffect } from "react";
import { AppSettings } from "@/types/connection";
import { ShellType } from "@/types/terminal";
import { detectAvailableShells } from "@/utils/shell-detection";
import { getShellLabel } from "@/utils/shellLabels";
import { useAppStore } from "@/store/appStore";
import { isWindows, getPlatform } from "@/utils/platform";
import { shouldOfferGitBashSetup } from "@/utils/gitBashSetup";
import { EXPERIMENTAL_SETTING_HINT, EXPERIMENTAL_SETTING_LABEL } from "@/utils/experimentalSetting";
import { Button, Select, SelectItem, Toggle, toast } from "@/components/ui";
import { ClipboardCopy } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { GitBashSetupDialog } from "@/components/OpenConnections/GitBashSetupDialog";
import { setFileLogLevel, getLogFilePath, getCredentialStoreStatus } from "@/services/api";
import { useAppInfo } from "@/hooks/useAppInfo";
import { buildRedactedDebugInfo } from "@/utils/debugInfo";
import { MASKED_IDENTIFIERS_NOTE } from "@/utils/exportRedaction";
import { frontendError, frontendLog } from "@/utils/frontendLog";
import { CrashDiagnosticsFields } from "./CrashDiagnosticsFields";
import { SettingsField } from "./SettingsField";
import { errorMessage } from "@/utils/errorMessage";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { DEFAULT_SHELL_ANCHOR } from "./settingsAnchors";
import { isStaleSelectValue, staleSelectLabel, staleSelectMessage } from "@/utils/staleSelectValue";

import { ICON_SIZE } from "@/components/ui/iconSize";
type FileLogLevel = NonNullable<AppSettings["fileLogLevel"]>;

/** Sentinel value for the "platform default" shell option (Radix Select forbids empty-string item values). */
const PLATFORM_DEFAULT_SHELL = "__platform_default__";

/** Sentinel value for the "Git Bash — set up…" row that launches the guided install (#1672). */
const GIT_BASH_SETUP = "__git_bash_setup__";

/**
 * A settings change: either the full replacement document or a functional updater
 * `(prev) => next`. The updater form lets a handler read the latest state at apply
 * time rather than spreading a captured render snapshot, so two edits fired
 * back-to-back before a re-render don't clobber each other (#2680).
 */
export type SettingsUpdate = AppSettings | ((prev: AppSettings) => AppSettings);

interface GeneralSettingsProps {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
  visibleFields?: Set<string>;
}

export function GeneralSettings({ settings, onChange, visibleFields }: GeneralSettingsProps) {
  const [availableShells, setAvailableShells] = useState<ShellType[]>([]);
  // Until the first detection lands, every saved shell would look missing.
  const [shellsDetected, setShellsDetected] = useState(false);
  const [gitBashSetupOpen, setGitBashSetupOpen] = useState(false);
  const [logFilePath, setLogFilePath] = useState<string | null>(null);
  const platformDefaultShell = useAppStore((s) => s.defaultShell);
  const appInfo = useAppInfo();

  // Resolve the log file location once so the control can point a user/supporter
  // straight at the file to read or attach to a bug report (OBS-011).
  useEffect(() => {
    getLogFilePath()
      .then(setLogFilePath)
      .catch(() => setLogFilePath(null));
  }, []);

  // Changing the log level both persists it (through the normal settings
  // document, via onChange) and applies it live to the running app (OBS-009).
  const handleLogLevelChange = useCallback(
    (value: FileLogLevel) => {
      onChange((prev) => ({ ...prev, fileLogLevel: value }));
      // The select shows the new level (#5859).
      setFileLogLevel(value).catch((err) => {
        const message = errorMessage(err);
        frontendError("general_settings", `failed to set log level: ${message}`);
        toast.failure({ title: `Couldn't change log verbosity`, reason: message });
      });
    },
    [onChange]
  );

  // Gather a consolidated diagnostics bundle for bug reports and copy it to the
  // clipboard. Everything is sourced from existing APIs and run through
  // redaction (inside buildDebugInfo) before it leaves the app (OBS-008).
  const handleCopyDebugInfo = useCallback(async () => {
    let credentialStoreMode: string | null = null;
    let credentialStoreStatus: string | null = null;
    try {
      const cred = await getCredentialStoreStatus();
      credentialStoreMode = cred.mode;
      credentialStoreStatus = cred.status;
    } catch (err) {
      // Credential-store status is best-effort; leave it unknown on failure.
      frontendLog(
        "general_settings",
        `credential-store status for debug info: ${errorMessage(err)}`
      );
    }
    try {
      const info = await buildRedactedDebugInfo({
        version: appInfo?.version ?? null,
        gitHash: appInfo?.gitHash ?? null,
        buildBranch: appInfo?.buildBranch ?? null,
        isDev: appInfo?.isDev ?? null,
        platform: getPlatform(),
        userAgent: navigator.userAgent,
        logFilePath,
        credentialStoreMode,
        credentialStoreStatus,
      });
      // Tauri clipboard plugin: navigator.clipboard rejects on macOS/WKWebView
      // when the window is not focused (#4327).
      await writeText(info);
      // toast-policy: no-in-place-surface — the debug info is on the clipboard
      toast.success("Debug info copied to clipboard");
    } catch (err) {
      const message = errorMessage(err);
      frontendError("general_settings", `failed to copy debug info: ${message}`);
      toast.failure({ title: `Couldn't copy debug info`, reason: message });
      throw err;
    }
  }, [appInfo, logFilePath]);

  const refreshShells = useCallback(() => {
    detectAvailableShells().then((shells) => {
      setAvailableShells(shells);
      setShellsDetected(true);
    });
  }, []);

  useEffect(() => {
    refreshShells();
  }, [refreshShells]);

  const show = (field: string) => !visibleFields || visibleFields.has(field);

  // Windows-only: when no Unix shell is detected, offer a guided Git-for-Windows
  // install instead of silently leaving bash unavailable (#1672).
  const offerGitBashSetup = shouldOfferGitBashSetup(isWindows(), availableShells);

  // A saved default shell that is no longer installed shows as
  // "<shell> (not found)" with a line saying so, never as a blank select
  // (#6991).
  const staleDefaultShell: ShellType | undefined =
    shellsDetected &&
    isStaleSelectValue(
      settings.defaultShell,
      availableShells.map((value) => ({ value }))
    )
      ? (settings.defaultShell as ShellType)
      : undefined;

  return (
    <>
      <div className="settings-panel__category">
        <SettingsSectionHeading>General</SettingsSectionHeading>

        {show("defaultShell") && (
          <SettingsField
            label="Default shell"
            hint={
              staleDefaultShell
                ? staleSelectMessage(getShellLabel(staleDefaultShell, platformDefaultShell))
                : "Default shell for new local terminal sessions."
            }
            hintVariant={staleDefaultShell ? "warning" : "default"}
            anchor={DEFAULT_SHELL_ANCHOR}
          >
            <Select
              data-testid="settings-default-shell"
              value={settings.defaultShell ?? PLATFORM_DEFAULT_SHELL}
              onChange={(value) => {
                // The "set up…" row launches the guided install rather than
                // selecting a shell — leave the current default untouched.
                if (value === GIT_BASH_SETUP) {
                  setGitBashSetupOpen(true);
                  return;
                }
                onChange((prev) => ({
                  ...prev,
                  defaultShell: value === PLATFORM_DEFAULT_SHELL ? undefined : value,
                }));
              }}
            >
              <SelectItem value={PLATFORM_DEFAULT_SHELL}>
                Platform default (
                {getShellLabel(platformDefaultShell, platformDefaultShell).replace(
                  " (platform default)",
                  ""
                )}
                )
              </SelectItem>
              {staleDefaultShell && (
                <SelectItem value={staleDefaultShell}>
                  {staleSelectLabel(getShellLabel(staleDefaultShell, platformDefaultShell))}
                </SelectItem>
              )}
              {availableShells.map((shell) => (
                <SelectItem key={shell} value={shell}>
                  {getShellLabel(shell, platformDefaultShell)}
                </SelectItem>
              ))}
              {offerGitBashSetup && (
                <SelectItem value={GIT_BASH_SETUP}>Git Bash — set up…</SelectItem>
              )}
            </Select>
          </SettingsField>
        )}

        {show("experimentalFeaturesEnabled") && (
          <SettingsField
            label={EXPERIMENTAL_SETTING_LABEL}
            hint={EXPERIMENTAL_SETTING_HINT}
            hintVariant="warning"
          >
            <Toggle
              checked={settings.experimentalFeaturesEnabled ?? false}
              onCheckedChange={(checked) =>
                onChange((prev) => ({ ...prev, experimentalFeaturesEnabled: checked }))
              }
              data-testid="settings-experimental-features"
            />
          </SettingsField>
        )}
      </div>

      {(show("fileLogLevel") || show("showCrashReportNotice")) && (
        <div className="settings-panel__category">
          <SettingsSectionHeading>Diagnostics</SettingsSectionHeading>

          {show("fileLogLevel") && (
            <>
              <SettingsField
                label="Log file verbosity"
                hint="How much termiHub writes to its log file. Use Debug when reporting a bug."
                help={
                  "Info is the default; changes apply immediately and persist across restarts. " +
                  (logFilePath ? `Log file: ${logFilePath}. ` : "") +
                  "The TERMIHUB_FILE_LOG environment variable overrides this at startup."
                }
                hintTestId="settings-file-log-level-hint"
                helpTestId="settings-file-log-level-help"
              >
                <Select
                  value={settings.fileLogLevel ?? "info"}
                  onChange={(value) => handleLogLevelChange(value as FileLogLevel)}
                  options={[
                    { value: "off", label: "Off" },
                    { value: "error", label: "Error" },
                    { value: "warn", label: "Warning" },
                    { value: "info", label: "Info (default)" },
                    { value: "debug", label: "Debug" },
                    { value: "trace", label: "Trace" },
                  ]}
                  aria-label="Log file verbosity"
                  data-testid="settings-file-log-level"
                />
              </SettingsField>

              <SettingsField
                label="Debug info"
                hint={MASKED_IDENTIFIERS_NOTE}
                help={`Copies a summary for a bug report: the app version, build, platform, log file path and credential store mode. ${MASKED_IDENTIFIERS_NOTE}`}
                hintTestId="settings-copy-debug-info-hint"
                helpTestId="settings-copy-debug-info-help"
              >
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<ClipboardCopy size={ICON_SIZE.sm} />}
                  onClick={handleCopyDebugInfo}
                  data-testid="settings-copy-debug-info"
                >
                  Copy debug info
                </Button>
              </SettingsField>
            </>
          )}

          {show("showCrashReportNotice") && (
            <CrashDiagnosticsFields settings={settings} onChange={onChange} />
          )}
        </div>
      )}

      <GitBashSetupDialog
        open={gitBashSetupOpen}
        onOpenChange={(open) => {
          setGitBashSetupOpen(open);
          // Re-detect on close so a just-installed Git Bash appears without an
          // app restart (#1672).
          if (!open) refreshShells();
        }}
        onInstallGuided={refreshShells}
      />
    </>
  );
}
