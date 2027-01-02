import { useState, useCallback, useId } from "react";
import { useAppStore } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useAgentListLoad } from "@/store/agentListLoad";
import { ConnectProgress } from "@/components/ui/ConnectProgress";
import { Button, DetailsList, DetailsRow } from "@/components/ui";
import { agentFailureStepLabel, agentFailureSteps } from "@/components/Sidebar/agentFailureReason";
import { AgentErrorMeta } from "@/types/terminal";
import { connectAgentWithCredentials } from "@/utils/connectAgent";
import { classifyAgentError, type ClassifiedAgentError } from "@/utils/classifyAgentError";
import { focusRequestForFailure } from "@/utils/connectFailureActions";
import { findLeafByTab } from "@/utils/panelTree";
import { getLayoutRenderTree } from "@/store/layoutSelectors";
import { clock } from "@/utils/clock";
import { t } from "@/i18n/catalog";
import "./AgentErrorTab.css";
import { ConnectFailureActions, ConnectFailureCause } from "./ConnectFailure";
import { ConnectTypeIcon } from "./ConnectTypeIcon";
import { NetworkStepButton } from "./NetworkStepButton";
import { DeletedConnectionTab } from "./DeletedConnectionTab";
import {
  agentErrorTabCanRetry,
  agentErrorTabCause,
  agentErrorTabHeading,
  agentErrorTabReason,
  agentHostOf,
} from "./agentErrorTabCause";

interface AgentErrorTabProps {
  tabId: string;
  meta: AgentErrorMeta;
  isVisible: boolean;
}

/** The connect screen's type chip for an agent's placeholder. */
const AGENT_TYPE_LABEL = "Remote agent";

/**
 * Shown in place of a terminal when a workspace agent connection cannot be established.
 * It rests on the shared connect-failure screen (#9386): the agent row's words
 * for why, the backend's behind Details, and only the actions that can help.
 * The tab turns into a live session as soon as its agent connects, from here
 * or anywhere else (`wireAgentErrorTabResolver`).
 */
export function AgentErrorTab({ tabId, meta, isVisible }: AgentErrorTabProps) {
  // A deleted saved connection's placeholder (#8957) shares this tab's look.
  const { deletedConnection } = meta;
  if (deletedConnection) {
    return (
      <DeletedConnectionTab
        tabId={tabId}
        meta={{ ...meta, deletedConnection }}
        isVisible={isVisible}
      />
    );
  }
  return <AgentUnavailableTab tabId={tabId} meta={meta} isVisible={isVisible} />;
}

/** The unreachable agent's placeholder, on the shared connect-failure screen. */
function AgentUnavailableTab({ tabId, meta, isVisible }: AgentErrorTabProps) {
  const [attempting, setAttempting] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<ClassifiedAgentError | null>(null);
  const [startedAt, setStartedAt] = useState(() => clock.now());
  const detailsId = useId();

  const view = useProjectedAgents();
  const listLoad = useAgentListLoad(meta.agentId);
  const connectRemoteAgent = useAppStore((s) => s.connectRemoteAgent);
  const requestPassword = useAppStore((s) => s.requestPassword);
  const resolveAgentErrorTabs = useAppStore((s) => s.resolveAgentErrorTabs);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const closeTab = useAppStore((s) => s.closeTab);

  const agent = view.remoteAgents.find((a) => a.id === meta.agentId);
  const cause = agentErrorTabCause(meta, view, listLoad, lastAttempt);
  const host = agentHostOf(view, meta.agentId);

  // `reenter`: Sign in again… asks for the password or passphrase even when
  // one is saved (#10131).
  const handleRetry = useCallback(
    async (reenter = false) => {
      if (!agent) return;
      setStartedAt(clock.now());
      setAttempting(true);
      setLastAttempt(null);
      try {
        const connected = await connectAgentWithCredentials(agent, {
          requestPassword,
          connectRemoteAgent,
          ...(reenter ? { reenter } : {}),
        });
        if (connected) resolveAgentErrorTabs(meta.agentId);
      } catch (err) {
        setLastAttempt(classifyAgentError(err, agent.config));
      } finally {
        // The attempt has settled: the screen follows the agent from here (#9386).
        setAttempting(false);
      }
    },
    [agent, meta.agentId, connectRemoteAgent, requestPassword, resolveAgentErrorTabs]
  );

  const handleClose = useCallback(() => {
    const leaf = findLeafByTab(getLayoutRenderTree(), tabId);
    if (leaf) closeTab(tabId, leaf.id);
  }, [closeTab, tabId]);

  const failedError = cause.kind === "not-connected" ? cause.error : null;
  const handleEdit = useCallback(() => {
    openConnectionEditorTab(
      meta.agentId,
      undefined,
      failedError ? focusRequestForFailure(failedError.kind, "ssh") : undefined
    );
  }, [meta.agentId, openConnectionEditorTab, failedError]);

  const common = {
    target: meta.agentName,
    typeLabel: AGENT_TYPE_LABEL,
    typeIcon: <ConnectTypeIcon type="remote-session" />,
    startedAt,
  };
  const closeAction = (
    <ConnectFailureActions onClose={handleClose} testIds={{ close: "agent-error-close-btn" }} />
  );

  if (attempting || cause.kind === "connecting") {
    return (
      <div className={rootClass(isVisible)} data-testid="agent-error-tab">
        <ConnectProgress
          {...common}
          details={[meta.definitionName]}
          phase="connecting"
          actions={closeAction}
        />
      </div>
    );
  }

  const heading = agentErrorTabHeading(cause);
  const reason = agentErrorTabReason(cause, meta, host);
  const canRetry = agentErrorTabCanRetry(cause) && agent !== undefined;
  // A secret typed wrong is typed again first, as on the agent's row; Retry,
  // which would send the same one, is secondary then (#10131).
  const signInAgain =
    canRetry && failedError !== null && agentFailureSteps(failedError).includes("sign-in-again");
  return (
    <div className={rootClass(isVisible)} data-testid="agent-error-tab">
      <ConnectProgress
        {...common}
        phase="failed"
        heading={heading}
        timeText=""
        announcement={`${heading}. ${reason}`}
        describedBy={detailsId}
        autoFocusPrimaryAction={isVisible}
        data-testid="agent-error-screen"
        actions={
          <ConnectFailureActions
            onRetry={canRetry ? () => void handleRetry() : undefined}
            retrySecondary={signInAgain}
            lead={
              signInAgain && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void handleRetry(true)}
                  data-testid="agent-error-sign-in-again-btn"
                >
                  {agentFailureStepLabel("sign-in-again")}
                </Button>
              )
            }
            onEdit={canRetry ? handleEdit : undefined}
            editLabel={t("agent.action.edit")}
            onClose={handleClose}
            afterRetry={
              failedError && (
                <NetworkStepButton
                  errorKind={failedError.kind}
                  host={host}
                  testId="agent-error-network-step-btn"
                />
              )
            }
            testIds={{
              retry: "agent-error-reconnect-btn",
              edit: "agent-error-edit-btn",
              close: "agent-error-close-btn",
            }}
          />
        }
      >
        {/* The shared details list of a placeholder tab (#9020); the reason is
            the shared failure cause, with the backend's words behind Details. */}
        <div className="agent-error-tab__details">
          <DetailsList id={detailsId}>
            <DetailsRow label="Agent">{meta.agentName}</DetailsRow>
            <DetailsRow label="Connection">{meta.definitionName}</DetailsRow>
            <DetailsRow label="Reason" tone="error">
              <ConnectFailureCause
                cause={{
                  kind: failedError?.kind ?? "other",
                  message: failedError?.rawError ?? "",
                  hint: { text: reason },
                }}
                testId="agent-error-cause"
              />
            </DetailsRow>
          </DetailsList>
        </div>
      </ConnectProgress>
    </div>
  );
}

/** The root's class: hidden while another tab of the panel is shown. */
function rootClass(isVisible: boolean): string {
  return `agent-error-tab${isVisible ? "" : " agent-error-tab--hidden"}`;
}
