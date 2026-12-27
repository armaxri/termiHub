import { useCallback } from "react";
import { ShieldAlert } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button, toast, Disclosure } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { t, tf } from "@/i18n/catalog";
import type { RowReasonStep } from "@/components/Sidebar/RowReasonLine";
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
  /**
   * The strip stands under the agent's row of the Remote agents tree, which
   * owns only tree items (#9377, as #9338's reason line): it is then hidden
   * from assistive tech and its buttons are pointer-only. The agent's row says
   * {@link agentLegacyServiceText} in its description and its menu lists
   * {@link agentLegacyServiceSteps}. The look stays the same. Default `false`.
   */
  inTree?: boolean;
}

/** A step of the root-service strip, as the agent row's menu lists it (#9377). */
export type AgentLegacyServiceStepId = "legacy-copy" | "legacy-setup";

/** What the root-service strip says, for its agent row's description (#9377). */
export function agentLegacyServiceText(): string {
  return `${t("agent.legacyService.title")}. ${t("agent.legacyService.note")}`;
}

/**
 * The strip's steps for its agent row's menu (#9377): Copy command, and Set
 * up agent… unless the menu has that item already (`menuHasSetup`) or a setup
 * runs right now.
 */
export function agentLegacyServiceSteps({
  menuHasSetup,
  setupRunning,
}: {
  menuHasSetup: boolean;
  setupRunning: boolean;
}): RowReasonStep<AgentLegacyServiceStepId>[] {
  return [
    { id: "legacy-copy", label: t("agent.legacyService.copyCommand") },
    ...(menuHasSetup || setupRunning
      ? []
      : [{ id: "legacy-setup" as const, label: t("agent.legacyService.setup") }]),
  ];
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
  inTree = false,
}: AgentLegacyServiceStripProps) {
  const handleCopy = useCallback(() => copyLegacyServiceCommand(command), [command]);
  // Under its agent's tree row: the row says it, its menu has the steps (#9377).
  const tabIndex = inTree ? -1 : undefined;

  return (
    <div
      className="agent-legacy-service"
      aria-hidden={inTree || undefined}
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
        summaryProps={{ tabIndex }}
      >
        <code>{command}</code>
      </Disclosure>
      <div className="agent-legacy-service__actions">
        <Button
          variant="secondary"
          size="sm"
          onClick={handleCopy}
          errorToast={false}
          tabIndex={tabIndex}
          data-testid={`agent-legacy-service-copy-${agentId}`}
        >
          {t("agent.legacyService.copy")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={onSetupAgent}
          disabled={setupRunning}
          tabIndex={tabIndex}
          data-testid={`agent-legacy-service-setup-${agentId}`}
        >
          {t("agent.legacyService.setup")}
        </Button>
      </div>
    </div>
  );
}
