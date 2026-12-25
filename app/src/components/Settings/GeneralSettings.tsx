import { DEFAULT_FILE_LOG_LEVEL, registeredDefaultState } from "./settingDefaultRules";
import { useCallback, useState, useEffect } from "react";
import { AppSettings } from "@/types/connection";
import { ShellType } from "@/types/terminal";
import { getWslDistroName } from "@/utils/shell-detection";
import {
  localShellValues,
  wslUnreadableReason,
  WSL_UNREADABLE_LABEL,
} from "@/utils/localShellChoices";
import { refreshLocalShellSources, useLocalShellSources } from "@/store/localShellChoices";
import { getShellLabel, shellDisplayName } from "@/utils/shellLabels";
import { useAppStore } from "@/store/appStore";
import { isWindows } from "@/utils/platform";
import { shouldOfferGitBashSetup } from "@/utils/gitBashSetup";
import { EXPERIMENTAL_SETTING_HINT, EXPERIMENTAL_SETTING_LABEL } from "@/utils/experimentalSetting";
import { Button, Select, SelectItem, Toggle, toast, type SelectOption } from "@/components/ui";
import { FileText } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { GitBashSetupDialog } from "@/components/OpenConnections/GitBashSetupDialog";
import { setFileLogLevel, getLogFilePath } from "@/services/api";
import { openReportProblem } from "@/components/Help/reportProblemStore";
import { MASKED_IDENTIFIERS_NOTE } from "@/utils/exportRedaction";
import { frontendError } from "@/utils/frontendLog";
import { CrashDiagnosticsFields } from "./CrashDiagnosticsFields";
import { SettingsField } from "./SettingsField";
import { errorMessage } from "@/utils/errorMessage";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { DEFAULT_SHELL_ANCHOR, settingAnchor } from "./settingsAnchors";
import { isStaleSelectValue, staleSelectLabel, staleSelectMessage } from "@/utils/staleSelectValue";
import {
  CUSTOM_SHELL,
  resolveNewTerminalStartFolder,
  type NewTerminalStartFolder,
} from "@/utils/defaultShellConfig";
import { DefaultShellPathField } from "./DefaultShellPathField";

import { ICON_SIZE } from "@/components/ui/iconSize";
type FileLogLevel = NonNullable<AppSettings["fileLogLevel"]>;

/** Settings ▸ General ▸ New terminal starts in (#8847). */
const NEW_TERMINAL_START_FOLDER_OPTIONS: SelectOption[] = [
  { value: "home", label: "Home folder" },
  { value: "current", label: "Folder of the current terminal" },
];

/** The log level used while the setting is unset. */

const FILE_LOG_LEVEL_OPTIONS = [
  { value: "off", label: "Off" },
  { value: "error", label: "Error" },
  { value: "warn", label: "Warning" },
  { value: "info", label: "Info" },
  { value: "debug", label: "Debug" },
  { value: "trace", label: "Trace" },
];

/** Sentinel value for the "platform default" shell option (Radix Select forbids empty-string item values). */
const PLATFORM_DEFAULT_SHELL = "__platform_default__";

/** Sentinel value of the disabled row that stands in for unreadable WSL distributions (#8845). */
const WSL_UNREADABLE = "__wsl_unreadable__";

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
  // The one list of local shells (#8845): the detected shells, then the WSL
  // distributions, as the new-terminal pickers offer them.
  const detectedShells = useLocalShellSources((s) => s.shells);
  const wslListing = useLocalShellSources((s) => s.wsl);
  const availableShells = localShellValues(detectedShells ?? [], wslListing) as ShellType[];
  const wslUnreadable = wslUnreadableReason(wslListing);
  // Until the first detection lands, every saved shell would look missing.
  const shellsDetected = detectedShells !== null && wslListing !== null;
  const [gitBashSetupOpen, setGitBashSetupOpen] = useState(false);
  const [logFilePath, setLogFilePath] = useState<string | null>(null);
  const platformDefaultShell = useAppStore((s) => s.defaultShell);
  const openLogViewerTab = useAppStore((s) => s.openLogViewerTab);

  // Resolve the log file location once so the control can point a user/supporter
  // straight at the file to read or attach to a bug report.
  useEffect(() => {
    getLogFilePath()
      .then(setLogFilePath)
      .catch(() => setLogFilePath(null));
  }, []);

  // Changing the log level both persists it (through the normal settings
  // document, via onChange) and applies it live to the running app.
  const handleLogLevelChange = useCallback(
    (value: FileLogLevel | undefined) => {
      // Unset on reset (#7893), so a later change of the default still applies.
      onChange((prev) => ({ ...prev, fileLogLevel: value }));
      // The select shows the new level (#5859).
      setFileLogLevel(value ?? DEFAULT_FILE_LOG_LEVEL).catch((err) => {
        const message = errorMessage(err);
        frontendError("general_settings", `failed to set log level: ${message}`);
        toast.failure({ title: `Couldn't change log verbosity`, reason: message });
      });
    },
    [onChange]
  );

  const refreshShells = useCallback(() => refreshLocalShellSources(), []);

  useEffect(() => {
    refreshShells();
  }, [refreshShells]);

  const show = (field: string) => !visibleFields || visibleFields.has(field);

  // Windows-only: when no Unix shell is detected, offer a guided Git-for-Windows
  // install instead of silently leaving bash unavailable (#1672).
  const offerGitBashSetup = shouldOfferGitBashSetup(
    isWindows(),
    (detectedShells ?? []) as ShellType[]
  );

  // A saved default shell that is no longer installed shows as
  // "<shell> (not found)" with a line saying so, never as a blank select
  // (#6991).
  const customDefaultShell = settings.defaultShell === CUSTOM_SHELL;
  // A WSL default is not called missing while the distributions cannot be
  // read: it is listed as it is (#8845).
  const unverifiedWslDefault =
    wslUnreadable !== null &&
    settings.defaultShell !== undefined &&
    getWslDistroName(settings.defaultShell as ShellType) !== null;
  const staleDefaultShell: ShellType | undefined =
    shellsDetected &&
    !customDefaultShell &&
    !unverifiedWslDefault &&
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
            defaultState={registeredDefaultState(
              "defaultShell",
              settings,
              // An "Other shell…" path goes with it (#7896).
              () =>
                onChange((prev) => ({
                  ...prev,
                  defaultShell: undefined,
                  defaultCustomShellPath: undefined,
                })),
              { defaultText: shellDisplayName(platformDefaultShell) }
            )}
          >
            <Select
              data-testid="settings-default-shell"
              value={settings.defaultShell ?? PLATFORM_DEFAULT_SHELL}
              onChange={(value) => {
                // The "set up…" row launches the guided install rather than
                // selecting a shell — leave the current default untouched.
                if (value === WSL_UNREADABLE) return;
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
                Platform default ({shellDisplayName(platformDefaultShell)})
              </SelectItem>
              {staleDefaultShell && (
                <SelectItem value={staleDefaultShell}>
                  {staleSelectLabel(getShellLabel(staleDefaultShell, platformDefaultShell))}
                </SelectItem>
              )}
              {availableShells.map((shell) => (
                <SelectItem key={shell} value={shell}>
                  {getShellLabel(shell, platformDefaultShell, "platform default")}
                </SelectItem>
              ))}
              {unverifiedWslDefault && settings.defaultShell && (
                <SelectItem value={settings.defaultShell}>
                  {getShellLabel(settings.defaultShell, platformDefaultShell, "platform default")}
                </SelectItem>
              )}
              {wslUnreadable !== null && (
                <SelectItem value={WSL_UNREADABLE} disabled description={wslUnreadable}>
                  {WSL_UNREADABLE_LABEL}
                </SelectItem>
              )}
              {offerGitBashSetup && (
                <SelectItem value={GIT_BASH_SETUP}>Git Bash — set up…</SelectItem>
              )}
              {/* A shell termiHub does not detect, by its path (#7896). */}
              <SelectItem value={CUSTOM_SHELL}>Other shell…</SelectItem>
            </Select>
          </SettingsField>
        )}

        {show("defaultShell") && customDefaultShell && (
          <DefaultShellPathField settings={settings} onChange={onChange} />
        )}

        {show("newTerminalStartFolder") && (
          <SettingsField
            anchor={settingAnchor("newTerminalStartFolder")}
            label="New terminal starts in"
            hint="Where a new local terminal starts."
            help="Folder of the current terminal: when the terminal you are in is a local or WSL shell whose folder termiHub knows, the new terminal starts there; otherwise in the home folder. A workspace's default directory still comes first for a local shell."
            hintTestId="settings-new-terminal-start-folder-hint"
            helpTestId="settings-new-terminal-start-folder-help"
            defaultState={registeredDefaultState(
              "newTerminalStartFolder",
              settings,
              () => onChange((prev) => ({ ...prev, newTerminalStartFolder: undefined })),
              { options: NEW_TERMINAL_START_FOLDER_OPTIONS }
            )}
          >
            <Select
              data-testid="settings-new-terminal-start-folder"
              value={resolveNewTerminalStartFolder(settings)}
              onChange={(value) =>
                onChange((prev) => ({
                  ...prev,
                  newTerminalStartFolder: value as NewTerminalStartFolder,
                }))
              }
              options={NEW_TERMINAL_START_FOLDER_OPTIONS}
            />
          </SettingsField>
        )}

        {show("experimentalFeaturesEnabled") && (
          <SettingsField
            anchor={settingAnchor("experimentalFeaturesEnabled")}
            label={EXPERIMENTAL_SETTING_LABEL}
            hint={EXPERIMENTAL_SETTING_HINT}
            hintVariant="warning"
            defaultState={registeredDefaultState("experimentalFeaturesEnabled", settings, () =>
              onChange((prev) => ({ ...prev, experimentalFeaturesEnabled: undefined }))
            )}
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
                anchor={settingAnchor("fileLogLevel")}
                label="Log file verbosity"
                hint="How much termiHub writes to its log file. Use Debug when reporting a bug."
                help={
                  "Info is the default; changes apply immediately and persist across restarts. " +
                  (logFilePath ? `Log file: ${logFilePath}. ` : "") +
                  "The TERMIHUB_FILE_LOG environment variable overrides this at startup."
                }
                hintTestId="settings-file-log-level-hint"
                helpTestId="settings-file-log-level-help"
                defaultState={registeredDefaultState(
                  "fileLogLevel",
                  settings,
                  () => handleLogLevelChange(undefined),
                  { options: FILE_LOG_LEVEL_OPTIONS }
                )}
              >
                <Select
                  value={settings.fileLogLevel ?? DEFAULT_FILE_LOG_LEVEL}
                  onChange={(value) => handleLogLevelChange(value as FileLogLevel)}
                  options={FILE_LOG_LEVEL_OPTIONS}
                  aria-label="Log file verbosity"
                  data-testid="settings-file-log-level"
                />
              </SettingsField>

              <SettingsField
                label="Report a problem"
                hint="Check what a report includes, attach diagnostics, then open the issue form."
                help={`The report shows the build info it prefills, lets you export and check a diagnostics zip, and opens the issue form in your browser. termiHub sends nothing itself. The Log viewer shows this session's log. ${MASKED_IDENTIFIERS_NOTE}`}
                hintTestId="settings-report-problem-hint"
                helpTestId="settings-report-problem-help"
                actions={
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<MEANING_ICONS.reportProblem size={ICON_SIZE.sm} />}
                      onClick={openReportProblem}
                      data-testid="settings-report-problem"
                    >
                      Report a problem…
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<FileText size={ICON_SIZE.sm} />}
                      onClick={openLogViewerTab}
                      data-testid="settings-open-log-viewer"
                    >
                      Log viewer
                    </Button>
                  </>
                }
              />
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
