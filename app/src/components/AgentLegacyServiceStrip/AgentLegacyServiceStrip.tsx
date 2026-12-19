import { useCallback } from "react";
import { ShieldAlert } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button, toast, Disclosure } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { t, tf } from "@/i18n/catalog";
import "./AgentLegacyServiceStrip.css";

/** Props for {@link AgentLegacyServiceStrip}. */
export interface AgentLegacyServiceStripProps {
  /** Id of the agent whose host still runs the root service (its test ids carry it). */
  agentId: string;
  /** Display name of the agent, named in the strip's accessible label. */
  agentName: string;
  /** The root command that removes the service, as the backend recorded it. */
  command: string;
  /** Open the agent's Set up agent dialog: setup removes the service. */
  onSetupAgent: () => void;
  /** A setup of this agent runs right now: Set up agent… waits for it. */
  setupRunning?: boolean;
}

/**
 * Copy the root command that removes the leftover service (#7821, #7858). A
 * failure raises its own error toast; the strip stays either way.
 */
export async function copyLegacyServiceCommand(command: string): Promise<void> {
  try {
    // Tauri clipboard plugin: navigator.clipboard rejects on macOS/WKWebView
    // when the window is not focused (#4327).
    await writeText(command);
  } catch (err) {
    frontendLog("agent_legacy_service", `Failed to copy the root command: ${errorMessage(err)}`);
    toast.failure({ title: t("agent.legacyService.copyFailed"), reason: err });
    return;
  }
  // toast-policy: no-in-place-surface — the command is on the clipboard
  toast.success(t("agent.legacyService.copied"));
}

/**
 * The warning strip under an agent row whose host still runs the root
 * `termihub-agent` service of the removed "Install as service" option
 * (#7662, #7858). It is an agent state, not a toast: the backend stores it
 * with the agent when an update or a setup finds the service, and clears it
 * once one finds it gone, so the strip stays across a dismissed toast, a
 * cancelled setup and a restart of termiHub. **Set up agent…** opens the setup,
 * which removes the service; **Copy command** copies the manual root command
 * and leaves the strip in place. Full width under the row, like the update
 * strip (#5821).
 */
export function AgentLegacyServiceStrip({
  agentId,
  agentName,
  command,
  onSetupAgent,
  setupRunning = false,
}: AgentLegacyServiceStripProps) {
  const handleCopy = useCallback(() => copyLegacyServiceCommand(command), [command]);

  return (
    <div
      className="agent-legacy-service"
      role="region"
      aria-label={tf("agent.legacyService.region", { agent: agentName })}
      data-testid={`agent-legacy-service-${agentId}`}
    >
      <div className="agent-legacy-service__head">
        <ShieldAlert
          size={ICON_SIZE.sm}
          className="agent-legacy-service__icon"
          aria-hidden="true"
        />
        <strong className="agent-legacy-service__title">{t("agent.legacyService.title")}</strong>
      </div>
      <span className="agent-legacy-service__note">{t("agent.legacyService.note")}</span>
      <Disclosure
        className="agent-legacy-service__command"
        data-testid={`agent-legacy-service-command-${agentId}`}
        summary={t("agent.legacyService.showCommand")}
      >
        <code>{command}</code>
      </Disclosure>
      <div className="agent-legacy-service__actions">
        <Button
          variant="secondary"
          size="sm"
          onClick={handleCopy}
          errorToast={false}
          data-testid={`agent-legacy-service-copy-${agentId}`}
        >
          {t("agent.legacyService.copy")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={onSetupAgent}
          disabled={setupRunning}
          data-testid={`agent-legacy-service-setup-${agentId}`}
        >
          {t("agent.legacyService.setup")}
        </Button>
      </div>
    </div>
  );
}
