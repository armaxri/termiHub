import React from "react";
import { AlertCircle, ArrowUp } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { ConfirmDialog, toast } from "@/components/ui";
import { formatRelativeTime } from "@/utils/formatters";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import {
  updateAgent,
  updateAgentForce,
  type AgentDeployConfig,
  type AgentDeployResult,
  type ConnectedHost,
} from "@/services/api";
import type { RemoteAgentConfig } from "@/types/terminal";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import { agentUpdateProgressToastId } from "@/hooks/useAgentUpdateOutcome";
import { useAppStore } from "@/store/appStore";
import { updatingMessage } from "@/components/AgentUpdateBanner/AgentUpdateBanner";
import {
  reportAgentUpdateError,
  reportAgentUpdateFailure,
} from "@/components/AgentUpdateBanner/agentUpdateError";
import { t, tf } from "@/i18n/catalog";
import "./UpdateAgentDialog.css";

/**
 * Whether `reported` (an agent's `--version`, which may carry an annotation
 * such as `0.3.0 (branch: main)`) is `expected`.
 */
function isVersion(reported: string | null, expected: string): boolean {
  return reported?.trim().split(/\s+/)[0] === expected;
}

/** Props for {@link UpdateAgentDialog}. */
export interface UpdateAgentDialogProps {
  /** Whether the dialog is open (controlled). */
  open: boolean;
  /** Called with the next open state (Cancel, close, ESC, or a successful update). */
  onOpenChange: (open: boolean) => void;
  /** Agent id the update targets. */
  agentId: string;
  /** Agent display name, shown in the dialog title. */
  agentName: string;
  /** SSH/agent connection config forwarded to the update command. */
  config: RemoteAgentConfig;
  /** Deploy config (remote path override). Defaults to `{}`. */
  deployConfig?: AgentDeployConfig;
  /** Currently installed agent version, or `null` if unknown. */
  installedVersion: string | null;
  /** Version the update would install. */
  availableVersion: string;
  /**
   * Hosts (other than this desktop) connected to the agent, from the
   * connected-host guard / `agent.list_connections`. When non-empty the dialog
   * shows the warning and the primary action forces the update (#1349).
   */
  otherHosts: ConnectedHost[];
  /** Called with the deploy result after a successful update. */
  onUpdated?: (result: AgentDeployResult) => void;
  /**
   * Open the Set up agent dialog for this agent: the leftover root service
   * note offers it as its action, since setup removes the service (#7821).
   */
  onSetupAgent?: () => void;
}

/**
 * Copy the manual root command of the leftover service note (#7821). A
 * failure raises its own error toast.
 */
async function copyLegacyCommand(command: string): Promise<void> {
  try {
    // Tauri clipboard plugin: navigator.clipboard rejects on macOS/WKWebView
    // when the window is not focused (#4327).
    await writeText(command);
  } catch (err) {
    frontendLog("agent_update", `Failed to copy the legacy service command: ${errorMessage(err)}`);
    toast.failure({ title: t("agent.update.legacyService.copyFailed"), reason: err });
    return;
  }
  // toast-policy: no-in-place-surface — the command is on the clipboard
  toast.success(t("agent.update.legacyService.copied"));
}

/**
 * Update Prompt dialog (see `docs/user-guide.md#remote-agents`). Shows
 * installed vs. available versions and — when other hosts are
 * connected to the agent — an amber warning listing them. Updating does not cut
 * those hosts off: each runs its own agent worker, which keeps running until
 * that host reconnects, and their sessions survive either way (#4037). With
 * other hosts the update is forced ({@link updateAgentForce}), and the action
 * reads "Tell other termiHubs and update" when the coordinated strategy will send them a
 * notice; with none it is a plain "Update" ({@link updateAgent}). Both actions
 * use the async Button lifecycle and surface success/failure feedback.
 */
export function UpdateAgentDialog({
  open,
  onOpenChange,
  agentId,
  agentName,
  config,
  deployConfig,
  installedVersion,
  availableVersion,
  otherHosts,
  onUpdated,
  onSetupAgent,
}: UpdateAgentDialogProps): React.ReactElement {
  const hasOtherHosts = otherHosts.length > 0;
  // Only the coordinated strategy sends other hosts a notice (#1616); the
  // immediate path updates without one (#4037).
  const notifiesOthers = hasOtherHosts && config.updateStrategy === "coordinated";
  // The result is raised once the dialog has closed: raised while it is open it
  // would land in the dialog's status line and vanish with it (#6718).
  const afterClose = useToastAfterClose(open);
  const setWaiting = useAppStore((s) => s.setAgentUpdateWaiting);

  // Each failure is raised once, in its own words (#7126); the confirm then
  // rejects with this so the dialog stays open without the Button's generic
  // "Couldn't complete that action".
  const keepOpen = (): Error => new Error("agent update did not happen");
  const failureTestId = `update-agent-error-${agentId}`;

  const runUpdate = async (): Promise<AgentDeployResult> => {
    const effectiveDeployConfig = deployConfig ?? {};
    try {
      return hasOtherHosts
        ? await updateAgentForce(agentId, config, effectiveDeployConfig)
        : await updateAgent(agentId, config, effectiveDeployConfig);
    } catch (err) {
      reportAgentUpdateError(err, agentName, { testId: failureTestId });
      throw keepOpen();
    }
  };

  // An update could not remove the root service an earlier setup installed
  // (#7774): say so once the dialog closes, whatever the update's outcome.
  // The same id replaces the note of an earlier attempt. It offers the way out
  // in place (#7821): Set up agent, which removes the service, and a copy of
  // the manual root command. The title names the risk; info is the toast's
  // strongest tone short of an error.
  const reportLegacyService = (result: AgentDeployResult): void => {
    const command = "legacyServiceCommand" in result ? result.legacyServiceCommand : undefined;
    if (!command) return;
    const testId = `update-agent-legacy-service-${agentId}`;
    afterClose(() =>
      // toast-policy: no-in-place-surface — the service is on the remote machine
      toast.info(tf("agent.update.legacyService.title", { agent: agentName }), {
        id: `agent-legacy-service-${agentId}`,
        description: t("agent.update.legacyService.next"),
        details: [tf("agent.update.legacyService.manual", { command })],
        duration: Infinity,
        testId,
        action: onSetupAgent && {
          label: t("agent.update.legacyService.setup"),
          onClick: onSetupAgent,
          testId: `${testId}-setup`,
        },
        cancel: {
          label: t("agent.update.legacyService.copy"),
          onClick: () => void copyLegacyCommand(command),
          testId: `${testId}-copy`,
        },
      })
    );
  };

  const handleConfirm = async (): Promise<void> => {
    frontendLog(
      "agent_update",
      `update ${agentId} (force=${hasOtherHosts}, otherHosts=${otherHosts.length})`
    );
    const result = await runUpdate();
    reportLegacyService(result);

    // The plain path can still report other hosts if any connected after the
    // dialog opened — keep the dialog open and let the user confirm again
    // (forced).
    if (result.kind === "otherHostsConnected") {
      onUpdated?.(result);
      const n = result.hosts.length;
      toast.failure({
        title: `Couldn't update the agent on ${agentName} yet`,
        reason: tf(n === 1 ? "agent.update.othersJoined.one" : "agent.update.othersJoined.other", {
          count: n,
        }),
        testId: `${failureTestId}-other-hosts`,
      });
      throw keepOpen();
    }

    // A coordinated-strategy update (#1616) was staged and dispatched: the agent
    // notified the other hosts and either restarts now (idle) or waits until its
    // last session closes. Either way it stays visible until it runs (#7126).
    if (result.kind === "coordinated") {
      const n = result.notifiedClients;
      const applying = result.applied;
      setWaiting(agentId, {
        version: availableVersion,
        fromVersion: installedVersion ?? undefined,
        activeSessions: applying ? 0 : result.activeSessions,
        phase: applying ? "applying" : "waiting",
      });
      if (applying) {
        afterClose(() =>
          toast.loading(updatingMessage(agentName), {
            id: agentUpdateProgressToastId(agentId),
            description:
              n > 0
                ? tf(n === 1 ? "agent.update.othersTold.one" : "agent.update.othersTold.other", {
                    count: n,
                  })
                : "It restarts and reconnects on its own.",
          })
        );
      }
      onUpdated?.(result);
      onOpenChange(false);
      return;
    }

    // The new binary refused to start, so the previous one was restored and
    // proven to run (#5207). The update did not happen: keep the dialog open and
    // say so, rather than reporting success.
    if (result.kind === "rolledBack") {
      onUpdated?.(result);
      reportAgentUpdateFailure(
        "rolledBack",
        { agentName, restoredVersion: result.restoredVersion },
        { testId: failureTestId }
      );
      throw keepOpen();
    }

    // The binary was installed but does not run, and there was no working
    // previous agent to restore.
    if (result.kind === "deployed" && !result.success) {
      onUpdated?.(result);
      reportAgentUpdateFailure("notStarting", { agentName }, { testId: failureTestId });
      throw keepOpen();
    }

    // Success only when the host now runs the version the update installs
    // (#7668); the backend reports a mismatch as `versionMismatch`, and this
    // holds the plain result to the same rule.
    if (
      result.kind === "versionMismatch" ||
      !isVersion(result.installedVersion, availableVersion)
    ) {
      onUpdated?.(result);
      reportAgentUpdateFailure(
        "versionMismatch",
        {
          agentName,
          installedVersion: result.installedVersion ?? undefined,
          expectedVersion: availableVersion,
        },
        { testId: failureTestId }
      );
      throw keepOpen();
    }

    // toast-policy: background — the update runs on after the dialog closes
    afterClose(() => toast.success(`Updated the agent on ${agentName} to v${availableVersion}.`));
    onUpdated?.(result);
    onOpenChange(false);
  };

  return (
    <ConfirmDialog
      open={open}
      title={`Update agent on ${agentName}`}
      description={`Update the termiHub agent on ${agentName}`}
      data-testid="update-agent-dialog"
      testIdBase="update-agent"
      confirmVariant="primary"
      confirmIcon={<ArrowUp size={ICON_SIZE.xs} aria-hidden="true" />}
      confirmLabel={notifiesOthers ? t("agent.update.notifyOthers") : "Update"}
      onConfirm={handleConfirm}
      confirmErrorToast={false}
      onCancel={() => onOpenChange(false)}
    >
      <div className="update-agent-dialog__versions">
        <div className="update-agent-dialog__ver-line">
          <span className="update-agent-dialog__ver-label">Installed</span>
          <span className="update-agent-dialog__ver-value">
            {installedVersion ? `v${installedVersion}` : "unknown"}
          </span>
        </div>
        <div className="update-agent-dialog__ver-line">
          <span className="update-agent-dialog__ver-label">Available</span>
          <span className="update-agent-dialog__ver-value">v{availableVersion}</span>
        </div>
      </div>

      {hasOtherHosts ? (
        <div className="update-agent-dialog__warning" data-testid="update-agent-other-hosts">
          <AlertCircle
            className="update-agent-dialog__warning-icon"
            size={ICON_SIZE.md}
            aria-hidden="true"
          />
          <div>
            {tf(
              otherHosts.length === 1
                ? "agent.update.othersConnected.one"
                : "agent.update.othersConnected.other",
              { count: otherHosts.length }
            )}
            <ul className="update-agent-dialog__hosts">
              {otherHosts.map((host) => (
                <li key={host.clientId}>
                  {host.client}{" "}
                  <span className="update-agent-dialog__host-time">
                    — connected {formatRelativeTime(host.connectedSince)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="update-agent-dialog__warning-hint">
              Their sessions keep running. They switch to the new version when they reconnect.
            </div>
          </div>
        </div>
      ) : (
        <p className="update-agent-dialog__note">{t("agent.update.othersNone")}</p>
      )}
    </ConfirmDialog>
  );
}
