/**
 * The failure actions of a terminal tab's session-end and reconnect strips
 * (#8496): the connect screen's {@link ConnectFailureActions} row, with the
 * same Edit connection and Ping host / Look up host for the same failure kind
 * ({@link terminalFailureSteps}). A strip has its own dismiss control, so it
 * shows no Close tab.
 */
import { useCallback, type ReactNode } from "react";
import { connectionIdentityForTabId, savedConnectionIdForTabId } from "@/store/appStore";
import {
  backendFamilyFromSessionType,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import { editConnectionForFailure, terminalFailureSteps } from "@/utils/connectFailureActions";
import { ConnectFailureActions } from "./ConnectFailure";
import { NetworkStepButton } from "./NetworkStepButton";

/** Props for {@link TerminalFailureActions}. */
export interface TerminalFailureActionsProps {
  tabId: string;
  /** Why the connect failed; picks the network step. */
  kind: ConnectionErrorKind;
  /** Retry the connection; omitted hides Retry. */
  onRetry?: () => void;
  /** Show Retry as a secondary action, because `lead` is the fix. */
  retrySecondary?: boolean;
  /** Actions before Retry: the strip's own primary actions. */
  lead?: ReactNode;
  /** Show Edit connection (a saved connection permitting). Default `true`. */
  offerEdit?: boolean;
  /** Test ids of the strip's buttons. */
  testIds: { retry?: string; edit: string; networkStep: string };
}

/** The shared failure row of a terminal strip (#8496). */
export function TerminalFailureActions({
  tabId,
  kind,
  onRetry,
  retrySecondary,
  lead,
  offerEdit = true,
  testIds,
}: TerminalFailureActionsProps) {
  const identity = connectionIdentityForTabId(tabId);
  const connectionId = savedConnectionIdForTabId(tabId);
  const sessionType = identity?.sessionType ?? "";
  const { canEdit, networkStepRunLocation } = terminalFailureSteps({
    sessionType,
    viaAgent: identity?.viaAgent ?? false,
    agentId: identity?.agentId,
    connectionId,
  });
  // The editor opens on the field the failure most likely needs fixed (#5183).
  const handleEdit = useCallback(() => {
    if (!connectionId) return;
    editConnectionForFailure(connectionId, kind, backendFamilyFromSessionType(sessionType));
  }, [connectionId, kind, sessionType]);
  return (
    <ConnectFailureActions
      lead={lead}
      onRetry={onRetry}
      retrySecondary={retrySecondary}
      afterRetry={
        networkStepRunLocation !== null && (
          <NetworkStepButton
            errorKind={kind}
            host={identity?.target}
            connectionId={connectionId}
            runLocation={networkStepRunLocation}
            testId={testIds.networkStep}
          />
        )
      }
      onEdit={offerEdit && canEdit ? handleEdit : undefined}
      testIds={{ retry: testIds.retry, edit: testIds.edit }}
    />
  );
}
