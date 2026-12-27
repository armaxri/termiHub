/**
 * Form for editing agent runtime settings that take effect: the agent's
 * monitoring, file browser and Docker switches (#9472), the default shell and
 * starting directory of new shell sessions, the background session
 * scrollback buffer (#9466), and the agent's log level and verbose protocol
 * tracing (#9473).
 *
 * Shown in the "Agent" tab of the connection editor when editing a remote agent
 * transport config. The default shell is picked from the shells a connected
 * agent lists; while the agent is not connected, the field says so with the
 * shared agent-offline notice and its Connect agent (#8518).
 */

import { useEffect, useId, useState } from "react";
import { AgentCapabilities, AgentSettings, RemoteAgentDefinition } from "@/types/connection";
import { Field, Input, NumberInput, Select, Toggle } from "@/components/ui";
import { SettingsField } from "@/components/Settings/SettingsField";
import { AgentOfflineNotice } from "@/components/AgentOfflineNotice/AgentOfflineNotice";
import { t, tf } from "@/i18n/catalog";

/**
 * Sentinel for the "auto-detect" shell option. Radix Select reserves the empty
 * string to clear the selection, so an explicit non-empty value is required and
 * mapped back to `null` (auto-detect) at the call site.
 */
const AUTO_DETECT_SHELL = "__auto__";

/** Log levels the agent applies to its tracing filter (#9473). */
const LOG_LEVELS = ["error", "warn", "info", "debug", "trace"] as const;

interface AgentSettingsFormProps {
  settings: AgentSettings;
  onChange: (settings: AgentSettings) => void;
  /** Capabilities from a connected agent, used to populate shell dropdown. */
  capabilities?: AgentCapabilities;
  /**
   * The saved agent being edited, for its real connection state (#8518);
   * absent for a new agent that is not saved yet.
   */
  agent?: Pick<RemoteAgentDefinition, "name" | "connectionState">;
  /** Connects {@link AgentSettingsFormProps.agent}, as its row's Connect does. */
  onConnect?: () => void;
}

/** What the Default shell field can offer, by the agent's real connection state. */
type ShellSource = "list" | "none" | "offline" | "connecting" | "unsaved";

function shellSource(
  agent: AgentSettingsFormProps["agent"],
  availableShells: readonly string[]
): ShellSource {
  if (!agent) return "unsaved";
  if (agent.connectionState === "connected") return availableShells.length > 0 ? "list" : "none";
  return agent.connectionState === "disconnected" ? "offline" : "connecting";
}

export function AgentSettingsForm({
  settings,
  onChange,
  capabilities,
  agent,
  onConnect,
}: AgentSettingsFormProps) {
  // Control ids so each field's `<label htmlFor>` names and activates its control.
  const fieldIdBase = useId();
  const shellId = `${fieldIdBase}-shell`;
  const startDirId = `${fieldIdBase}-start-dir`;
  const scrollbackId = `${fieldIdBase}-scrollback`;
  const logLevelId = `${fieldIdBase}-log-level`;
  const shellWhyId = `${fieldIdBase}-shell-why`;
  const availableShells = capabilities?.availableShells ?? [];
  const source = shellSource(agent, availableShells);

  const update = <K extends keyof AgentSettings>(key: K, value: AgentSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };

  // The persisted buffer size is a required `number`, but the field must be
  // able to read blank while the user retypes a value. Track the editable
  // `number | ""` locally and only persist an in-range number — a blank or
  // out-of-range entry leaves the last valid value untouched rather than
  // silently coercing to a default.
  const [scrollbackMb, setScrollbackMb] = useState<number | "">(
    settings.persistentScrollbackBufferSizeMb
  );
  useEffect(() => {
    setScrollbackMb(settings.persistentScrollbackBufferSizeMb);
  }, [settings.persistentScrollbackBufferSizeMb]);

  const handleScrollbackChange = (value: number | "") => {
    setScrollbackMb(value);
    if (value !== "" && value >= 1 && value <= 64) {
      update("persistentScrollbackBufferSizeMb", value);
    }
  };

  return (
    <div>
      <div className="settings-panel__category">
        <h3 className="settings-panel__category-title">Features</h3>

        <SettingsField
          label="System monitoring"
          hint="Show CPU, memory and disk usage of this agent's sessions in the status bar."
        >
          <Toggle
            checked={settings.enableMonitoring}
            onCheckedChange={(v) => update("enableMonitoring", v)}
            aria-label="System monitoring"
            data-testid="agent-settings-monitoring-toggle"
          />
        </SettingsField>

        <SettingsField
          label="File browser (SFTP)"
          hint="Browse and transfer the files of this agent's sessions."
        >
          <Toggle
            checked={settings.enableFileBrowser}
            onCheckedChange={(v) => update("enableFileBrowser", v)}
            aria-label="File browser (SFTP)"
            data-testid="agent-settings-file-browser-toggle"
          />
        </SettingsField>

        <SettingsField
          label="Docker sessions"
          hint="Open terminal sessions inside Docker containers on the remote host."
        >
          <Toggle
            checked={settings.enableDocker}
            onCheckedChange={(v) => update("enableDocker", v)}
            aria-label="Docker sessions"
            data-testid="agent-settings-docker-toggle"
          />
        </SettingsField>
      </div>

      <div className="settings-panel__category">
        <h3 className="settings-panel__category-title">Session defaults</h3>

        <Field
          variant="settings"
          label="Default shell"
          htmlFor={shellId}
          hint={
            source === "none"
              ? t("agent.shells.none")
              : source === "unsaved"
                ? t("agent.shells.unsaved")
                : "Shell used for new sessions. Leave empty to auto-detect."
          }
          details={
            agent && (source === "offline" || source === "connecting") ? (
              <AgentOfflineNotice
                state={source === "offline" ? "disconnected" : "connecting"}
                heading={tf(
                  source === "offline" ? "agent.shells.offline" : "agent.shells.connecting",
                  { agent: agent.name }
                )}
                reason={t(
                  source === "offline"
                    ? "agent.shells.offlineReason"
                    : "agent.shells.connectingReason"
                )}
                reasonId={shellWhyId}
                onConnect={() => onConnect?.()}
                testId="agent-settings-shell-offline"
                headingTestId="agent-settings-shell-offline-status"
                connectTestId="agent-settings-shell-connect"
              />
            ) : undefined
          }
        >
          {source === "list" ? (
            <Select
              value={settings.defaultShell ?? AUTO_DETECT_SHELL}
              onChange={(v) => update("defaultShell", v === AUTO_DETECT_SHELL ? null : v)}
              id={shellId}
              options={[
                { value: AUTO_DETECT_SHELL, label: "Auto-detect" },
                ...availableShells.map((shell) => ({ value: shell, label: shell })),
              ]}
            />
          ) : (
            <Input
              id={shellId}
              type="text"
              placeholder="Auto-detect"
              value={settings.defaultShell ?? ""}
              onChange={(e) => update("defaultShell", e.target.value || null)}
              aria-describedby={
                source === "offline" || source === "connecting" ? shellWhyId : undefined
              }
            />
          )}
        </Field>

        <SettingsField
          label="Starting directory"
          htmlFor={startDirId}
          hint="Working directory for new sessions. Leave empty for the shell default."
        >
          <Input
            id={startDirId}
            type="text"
            value={settings.startingDirectory}
            onChange={(e) => update("startingDirectory", e.target.value)}
            placeholder="~"
          />
        </SettingsField>
      </div>

      <div className="settings-panel__category">
        <h3 className="settings-panel__category-title">Background sessions</h3>

        <SettingsField
          label="Background session scrollback buffer"
          htmlFor={scrollbackId}
          hint="Size of the ring buffer kept on the agent for background sessions (1–64 MiB). Changes apply to newly started sessions."
        >
          <NumberInput
            id={scrollbackId}
            min={1}
            max={64}
            step={1}
            value={scrollbackMb}
            onValueChange={handleScrollbackChange}
          />
        </SettingsField>
      </div>

      <div className="settings-panel__category">
        <h3 className="settings-panel__category-title">Diagnostics</h3>

        <SettingsField
          label="Log level"
          htmlFor={logLevelId}
          hint="Verbosity of the agent's own log. Applies at once while the agent is connected."
        >
          <Select
            id={logLevelId}
            value={settings.logLevel}
            onChange={(v) => update("logLevel", v as AgentSettings["logLevel"])}
            options={LOG_LEVELS.map((level) => ({
              value: level,
              label: level.charAt(0).toUpperCase() + level.slice(1),
            }))}
          />
        </SettingsField>

        <SettingsField
          label="Verbose protocol tracing"
          hint="Log every message between termiHub and the agent, with passwords and keys removed. Useful for debugging connection issues."
        >
          <Toggle
            checked={settings.verboseTracing}
            onCheckedChange={(v) => update("verboseTracing", v)}
          />
        </SettingsField>
      </div>
    </div>
  );
}
