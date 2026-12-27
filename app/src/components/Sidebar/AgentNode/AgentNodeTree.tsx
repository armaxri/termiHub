import { RefreshCw } from "lucide-react";
import type { TabMark } from "@/utils/tabStatus";
import { useAppStore } from "@/store/appStore";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentSessionInfo, AgentDefinitionInfo, AgentFolderInfo } from "@/services/api";
import { AgentListEmptyHint } from "../AgentListEmptyHint";
import { InlineFolderInput } from "../InlineFolderInput";
import { SelectionCountLine } from "../SelectionCountLine";
import { agentReconnectingLine } from "../agentReconnectingLine";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { AgentConnectionItem } from "./AgentConnectionItem";
import { AgentFolderNode } from "./AgentFolderNode";
import type { AgentListLoad } from "@/store/agentListLoad";
import type { AgentDefinitionActions } from "./useAgentDefinitionActions";
import type { AgentSessionActions } from "./useAgentSessionActions";
import type { AgentTree } from "./useAgentTree";
import type { AgentSessionGroups as SessionGroups } from "../splitAgentSessions";
import { AgentSessionGroups } from "./AgentSessionGroups";
import { AgentSectionLabel } from "./AgentSectionLabel";
import { noResultsLabel } from "@/utils/searchHighlight";

/** Props of {@link AgentNodeTree}. */
export interface AgentNodeTreeProps {
  agent: RemoteAgentDefinition;
  isReconnecting: boolean;
  /** The agent needs an update before it works (#8268): its empty list offers no new connection. */
  updateRequired: boolean;
  /** Why the link dropped, while the agent reconnects (#7125). */
  reconnectCause: string | undefined;
  agentSessions: AgentSessionInfo[];
  agentDefinitions: AgentDefinitionInfo[];
  agentFolders: AgentFolderInfo[];
  /** The agent's sessions, split into live and ended ones (#7484). */
  sessionGroups: SessionGroups;
  sessionLabels: ReadonlyMap<string, string>;
  sessionNames: readonly string[];
  openSessionTabs: ReadonlyMap<string, string>;
  /** The status mark of each open session's tab, by session id (#7498). */
  openSessionStatuses: ReadonlyMap<string, TabMark>;
  /** The normalized query the rows highlight (#6848). */
  highlightQuery: string;
  /** Whether the saved connections have loaded since the latest connect (#7453). */
  listLoad: AgentListLoad | undefined;
  /** The root New Folder input is open. */
  creatingFolder: boolean;
  setCreatingFolder: (creating: boolean) => void;
  tree: AgentTree;
  sessionActions: AgentSessionActions;
  definitionActions: AgentDefinitionActions;
}

/**
 * A connected (or reconnecting) agent's tree: the reconnecting line, its
 * session groups, then its saved connections, with the no-match and empty
 * states.
 */
export function AgentNodeTree({
  agent,
  isReconnecting,
  updateRequired,
  reconnectCause,
  agentSessions,
  agentDefinitions,
  agentFolders,
  sessionGroups,
  sessionLabels,
  sessionNames,
  openSessionTabs,
  openSessionStatuses,
  highlightQuery,
  listLoad,
  creatingFolder,
  setCreatingFolder,
  tree,
  sessionActions,
  definitionActions,
}: AgentNodeTreeProps) {
  const createAgentFolder = useAppStore((s) => s.createAgentFolder);
  const refreshAgentSessions = useAppStore((s) => s.refreshAgentSessions);
  const {
    filter,
    treeBuckets,
    folderCounts,
    folderRename,
    folderMoves,
    clearDefSelection,
    visibleRootFolders,
    visibleRootDefinitions,
    hasFilterMatches,
    rootNames,
    selectedDefIds,
    dragSelection,
    activeIndex,
    getNodeIndex,
    getRowRef,
    handleTreeKeyDown,
    handleRowFocus,
    treeNav,
    agentFolderTargets,
    stableOpenDefinition,
    stableNewConnection,
    stableEditDefinition,
    stableDuplicateDefinition,
    stableNetworkTool,
    stableDefClick,
    stableStartPersistent,
    stableAttachPersistent,
    stableStopPersistent,
    stableMoveDefinitionToFolder,
    stableTreeKeyDown,
  } = tree;
  const { handleAttachSession, handleReconnectSessionTab } = sessionActions;
  const { handleNewConnection, handleStopActiveSession } = definitionActions;
  const hasContent =
    agentSessions.length > 0 || agentDefinitions.length > 0 || agentFolders.length > 0;
  return (
    <>
      {/* Reconnecting banner */}
      {isReconnecting && (
        <div className="agent-node__hint agent-node__hint--reconnecting">
          <RefreshCw size={ICON_SIZE.xs} />
          <span data-testid={`agent-reconnecting-line-${agent.id}`}>
            {agentReconnectingLine(reconnectCause)}
          </span>
        </div>
      )}

      <AgentSessionGroups
        agentId={agent.id}
        groups={sessionGroups}
        sessionLabels={sessionLabels}
        sessionNames={sessionNames}
        openSessionTabs={openSessionTabs}
        openSessionStatuses={openSessionStatuses}
        activeIndex={activeIndex}
        getNodeIndex={getNodeIndex}
        getRowRef={getRowRef}
        onTreeKeyDown={handleTreeKeyDown}
        onRowFocus={handleRowFocus}
        onAttach={handleAttachSession}
        onReconnect={handleReconnectSessionTab}
        onStop={handleStopActiveSession}
      />

      {/* Saved connections section label (only when sessions also exist) */}
      {agentSessions.length > 0 && (agentDefinitions.length > 0 || agentFolders.length > 0) && (
        <AgentSectionLabel>Saved connections</AgentSectionLabel>
      )}

      {/* Inline folder creation at root */}
      {creatingFolder && (
        <InlineFolderInput
          depth={1}
          validate={(name) => folderRename.validateNew(null, name)}
          onConfirm={(name) => {
            createAgentFolder(agent.id, name, null);
            setCreatingFolder(false);
          }}
          onCancel={() => setCreatingFolder(false)}
        />
      )}

      {/* Root folders */}
      {visibleRootFolders.map((folder) => (
        <AgentFolderNode
          key={folder.id}
          agentId={agent.id}
          folder={folder}
          buckets={treeBuckets}
          folderCounts={folderCounts}
          folderRename={folderRename}
          folderMoves={folderMoves}
          siblingNames={rootNames}
          depth={1}
          selectedDefIds={selectedDefIds}
          dragSelection={dragSelection}
          onOpenDefinition={stableOpenDefinition}
          onNewConnection={stableNewConnection}
          onEditDefinition={stableEditDefinition}
          onDuplicateDefinition={stableDuplicateDefinition}
          onNetworkTool={stableNetworkTool}
          onDefinitionClick={stableDefClick}
          onStartPersistent={stableStartPersistent}
          onAttachPersistent={stableAttachPersistent}
          onStopPersistent={stableStopPersistent}
          folderTargets={agentFolderTargets}
          onMoveDefinitionToFolder={stableMoveDefinitionToFolder}
          {...treeNav}
        />
      ))}

      {/* Root connections (no folder) */}
      {visibleRootDefinitions.map((def) => {
        const defIndex = getNodeIndex(def.id);
        return (
          <AgentConnectionItem
            key={def.id}
            agentId={agent.id}
            definition={def}
            depth={1}
            atRoot
            siblingNames={rootNames}
            highlightQuery={highlightQuery}
            isSelected={selectedDefIds.has(def.id)}
            dragSelection={dragSelection}
            onOpen={stableOpenDefinition}
            onEdit={stableEditDefinition}
            onDuplicate={stableDuplicateDefinition}
            onNetworkTool={stableNetworkTool}
            onConnectionClick={stableDefClick}
            onStartPersistent={stableStartPersistent}
            onAttachPersistent={stableAttachPersistent}
            onStopPersistent={stableStopPersistent}
            folderTargets={agentFolderTargets}
            onMoveToFolder={stableMoveDefinitionToFolder}
            rowIndex={defIndex}
            tabStop={defIndex === activeIndex}
            getRowRef={getRowRef}
            onTreeKeyDown={stableTreeKeyDown}
            onRowFocus={handleRowFocus}
          />
        );
      })}

      {/* "3 selected · Clear" while saved connections are multi-selected (#6838). */}
      {selectedDefIds.size > 1 && (
        <SelectionCountLine
          count={selectedDefIds.size}
          onClear={clearDefSelection}
          testIdPrefix={`agent-selection-${agent.id}`}
          // In the agent's tree group (#9354): the rows say they are selected.
          inTree
        />
      )}

      {/* No-match state while filtering; the agent's row says it, the tree
          owns only tree items (#9354). */}
      {filter && !hasFilterMatches && agentSessions.length === 0 && (
        <p className="agent-node__hint" aria-hidden="true">
          {noResultsLabel("connections", filter.query)}
        </p>
      )}

      {/* Empty state, said only once a load came back empty (#7453). */}
      {!hasContent && !filter && (
        <AgentListEmptyHint
          agentId={agent.id}
          load={listLoad}
          isReconnecting={isReconnecting}
          updateRequired={updateRequired}
          onNewConnection={() => handleNewConnection(null)}
          onRetry={() => void refreshAgentSessions(agent.id)}
        />
      )}
    </>
  );
}
