import { useState, useCallback, useId } from "react";
import { WifiOff, RefreshCw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { Button, ContentOverlay, Spinner } from "@/components/ui";
import { AgentErrorMeta } from "@/types/terminal";
import { resolveConnectionCredential } from "@/utils/resolveConnectionCredential";
import { ensureCredentialStoreUnlocked } from "@/utils/ensureCredentialStoreUnlocked";
import { errorMessage } from "@/utils/errorMessage";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./AgentErrorTab.css";
import { connectionStateHeading, connectionVerb } from "@/utils/connectionStateCopy";
import { DeletedConnectionTab } from "./DeletedConnectionTab";

interface AgentErrorTabProps {
  tabId: string;
  meta: AgentErrorMeta;
  isVisible: boolean;
}

/**
 * Shown in place of a terminal when a workspace agent connection cannot be established.
 * Styled like a terminal so it fits naturally in split panels and the zoom overlay.
 * The reconnect button re-attempts the full agent session and, on success, replaces
 * all error tabs for that agent with live terminal tabs.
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
  return <AgentUnavailableTab meta={meta} isVisible={isVisible} />;
}

/** The unreachable agent's placeholder, with its reconnect button. */
function AgentUnavailableTab({ meta, isVisible }: Omit<AgentErrorTabProps, "tabId">) {
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [reconnectError, setReconnectError] = useState<string | null>(null);
  const detailsId = useId();
  const reconnectErrorId = useId();

  const connectRemoteAgent = useAppStore((s) => s.connectRemoteAgent);
  const resolveAgentErrorTabs = useAppStore((s) => s.resolveAgentErrorTabs);

  const handleReconnect = useCallback(async () => {
    setIsReconnecting(true);
    setReconnectError(null);
    try {
      const agent = currentAgentsView().remoteAgents.find((a) => a.id === meta.agentId);
      let password: string | undefined;

      if (agent) {
        // Unlock the credential store first if it's a locked master-password
        // store and this agent uses a stored credential (no-op otherwise).
        const proceed = await ensureCredentialStoreUnlocked({
          authMethod: agent.config.authMethod,
          savePassword: agent.config.savePassword === true,
          credentialRef: agent.config.credentialRef,
        });
        if (!proceed) {
          setIsReconnecting(false);
          return;
        }
        const resolution = await resolveConnectionCredential(
          meta.agentId,
          agent.config.authMethod,
          agent.config.savePassword === true,
          agent.config.credentialRef
        );
        if (resolution.usedStoredCredential && resolution.password) {
          password = resolution.password;
        }
      }

      await connectRemoteAgent(meta.agentId, password);
      resolveAgentErrorTabs(meta.agentId);
    } catch (err) {
      setReconnectError(errorMessage(err));
      setIsReconnecting(false);
    }
  }, [meta.agentId, connectRemoteAgent, resolveAgentErrorTabs]);

  // A failure the user must act on (#4514): the reason lives in the details rows,
  // and a failed manual reconnect changes the announcement so it is spoken too.
  const announcement = reconnectError
    ? `${connectionStateHeading("failed")}. ${reconnectError}`
    : `Agent connection unavailable. ${meta.agentName}, ${meta.definitionName}: ${meta.error}`;

  return (
    <div
      className={`agent-error-tab${isVisible ? "" : " agent-error-tab--hidden"}`}
      data-testid="agent-error-tab"
    >
      <ContentOverlay
        icon={<WifiOff size={ICON_SIZE.hero} className="agent-error-tab__icon" />}
        heading="Agent connection unavailable"
        announce="assertive"
        announcement={announcement}
        describedBy={reconnectError ? `${detailsId} ${reconnectErrorId}` : detailsId}
        autoFocusPrimaryAction={isVisible}
        actions={
          <div className="agent-error-tab__actions">
            <Button
              variant="primary"
              size="sm"
              icon={
                isReconnecting ? (
                  <Spinner icon={RefreshCw} size={ICON_SIZE.sm} label={null} />
                ) : (
                  <RefreshCw size={ICON_SIZE.sm} />
                )
              }
              onClick={() => void handleReconnect()}
              disabled={isReconnecting}
              data-testid="agent-error-reconnect-btn"
            >
              {isReconnecting
                ? connectionStateHeading("reconnecting")
                : connectionVerb("reconnect")}
            </Button>
            {reconnectError && (
              <span id={reconnectErrorId} className="agent-error-tab__reconnect-error">
                {reconnectError}
              </span>
            )}
          </div>
        }
      >
        <div id={detailsId} className="agent-error-tab__details">
          <div className="agent-error-tab__row">
            <span className="agent-error-tab__label">Agent</span>
            <span className="agent-error-tab__value">{meta.agentName}</span>
          </div>
          <div className="agent-error-tab__row">
            <span className="agent-error-tab__label">Connection</span>
            <span className="agent-error-tab__value">{meta.definitionName}</span>
          </div>
          <div className="agent-error-tab__row">
            <span className="agent-error-tab__label">Reason</span>
            <span className="agent-error-tab__value agent-error-tab__value--error">
              {meta.error}
            </span>
          </div>
        </div>
      </ContentOverlay>
    </div>
  );
}
