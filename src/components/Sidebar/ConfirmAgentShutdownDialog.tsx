import { ConfirmDialog } from "@/components/ui";
import { t } from "@/i18n/catalog";
import {
  agentShutdownMessage,
  agentShutdownTitle,
  type AgentShutdownImpact,
} from "./agentShutdown";

/** An agent shutdown waiting for the user's answer. */
export interface PendingAgentShutdown {
  agentName: string;
  /** What the shutdown ends, stops and leaves running, counted when asked. */
  impact: AgentShutdownImpact;
}

interface ConfirmAgentShutdownDialogProps {
  /** The shutdown pending a confirm, or null when idle. */
  pending: PendingAgentShutdown | null;
  onConfirm: () => void;
  onCancel: () => void;
  /** Test hook for the dialog (defaults to `confirm-agent-shutdown-dialog`). */
  "data-testid"?: string;
}

/**
 * Confirm before shutting an agent down (#7123). Shared by the agent row's "…"
 * menu, its context menu and Open connections, so every Shut down asks the same
 * question and states what really happens: the open tabs end, the tunnels and
 * services stop, and background sessions keep running.
 */
export function ConfirmAgentShutdownDialog({
  pending,
  onConfirm,
  onCancel,
  "data-testid": testId = "confirm-agent-shutdown-dialog",
}: ConfirmAgentShutdownDialogProps) {
  return (
    <ConfirmDialog
      open={pending !== null}
      title={pending ? agentShutdownTitle(pending.agentName) : ""}
      variant="danger"
      message={pending ? agentShutdownMessage(pending.impact) : ""}
      confirmLabel={t("agent.shutdown.confirm.label")}
      confirmVariant="danger"
      data-testid={testId}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
