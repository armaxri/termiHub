/**
 * The failure actions of a terminal tab's session-end and reconnect strips
 * (#8496): the connect screen's {@link ConnectFailureActions} row, with the
 * same Edit connection (Edit as connection… for a session never saved,
 * #10235) and Ping host / Look up host for the same failure kind
 * ({@link terminalFailureSteps}). A strip has its own dismiss control, so it
 * shows no Close tab.
 */
import { useCallback, type ReactNode } from "react";
import {
  agentDefinitionIdForTabId,
  connectionIdentityForTabId,
  savedConnectionIdForTabId,
  useAppStore,
} from "@/store/appStore";
import { clock } from "@/utils/clock";
import type { ConnectionEditorFocusRequest } from "@/types/terminal";
import {
  backendFamilyFromSessionType,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import {
  editActionLabel,
  editConnectionForFailure,
  editSessionAsConnection,
  terminalFailureSteps,
} from "@/utils/connectFailureActions";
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
  /**
   * The editor fields Edit connection focuses, most likely first, where the
   * failure kind does not pick them (a shell that exited at once, #8753).
   */
  editFields?: readonly string[];
  /** Edit connection is the fix: first, primary and focused (#8753). */
  editPrimary?: boolean;
  /**
   * For a session run through an agent, Edit connection opens the agent's
   * saved definition it was opened from (#9506): its settings are the fix,
   * not the agent link's.
   */
  editAgentDefinition?: boolean;
  /** Test ids of the strip's buttons. */
  testIds: { retry?: string; edit: string; networkStep: string };
}

/** The editor focus request for `editFields`, most likely first; none when empty. */
function focusRequestFor(
  editFields: readonly string[] | undefined
): ConnectionEditorFocusRequest | undefined {
  if (!editFields || editFields.length === 0) return undefined;
  const [field, ...alternates] = editFields;
  return { field, ...(alternates.length > 0 ? { alternates } : {}), nonce: clock.now() };
}

/** The shared failure row of a terminal strip (#8496). */
export function TerminalFailureActions({
  tabId,
  kind,
  onRetry,
  retrySecondary,
  lead,
  offerEdit = true,
  editFields,
  editPrimary,
  editAgentDefinition = false,
  testIds,
}: TerminalFailureActionsProps) {
  const identity = connectionIdentityForTabId(tabId);
  const connectionId = savedConnectionIdForTabId(tabId);
  const sessionType = identity?.sessionType ?? "";
  const config = useAppStore((s) => s.tabContent[tabId]?.config);
  const steps = terminalFailureSteps({
    sessionType,
    viaAgent: identity?.viaAgent ?? false,
    agentId: identity?.agentId,
    connectionId,
    config,
  });
  const { networkStepRunLocation } = steps;
  // The agent definition an agent session was opened from (#9506).
  const agentId = identity?.viaAgent ? identity.agentId : undefined;
  const definitionId =
    editAgentDefinition && agentId ? agentDefinitionIdForTabId(tabId) : undefined;
  const canEditSaved = steps.canEdit || definitionId !== undefined;
  const canEdit = canEditSaved || steps.editAsConnection;
  // The editor opens on the field the failure most likely needs fixed (#5183).
  const handleEdit = useCallback(() => {
    const focus = focusRequestFor(editFields);
    if (agentId && definitionId) {
      useAppStore.getState().openAgentDefinitionEditorTab(agentId, definitionId, undefined, focus);
      return;
    }
    if (!connectionId) {
      // A session never saved is edited as a new connection (#10235).
      if (steps.editAsConnection && config) editSessionAsConnection(config, kind, focus);
      return;
    }
    if (focus) {
      useAppStore.getState().openConnectionEditorTab(connectionId, undefined, focus);
      return;
    }
    editConnectionForFailure(connectionId, kind, backendFamilyFromSessionType(sessionType));
  }, [
    agentId,
    definitionId,
    connectionId,
    kind,
    sessionType,
    editFields,
    steps.editAsConnection,
    config,
  ]);
  return (
    <ConnectFailureActions
      lead={lead}
      onRetry={onRetry}
      retrySecondary={retrySecondary}
      editPrimary={editPrimary}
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
      editLabel={editActionLabel(canEditSaved)}
      testIds={{ retry: testIds.retry, edit: testIds.edit }}
    />
  );
}
