import { useMemo } from "react";
import type { AgentDefinitionInfo } from "@/services/api";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import {
  agentDefinitionFileActions,
  browseFilesOf,
  openTabOfAgentDefinition,
  openTransferViewOf,
} from "@/utils/connectionFileActions";
import { ConnectionFileMenuItems } from "./ConnectionFileMenuItems";

/** Props of {@link AgentDefFileMenuItems}. */
export interface AgentDefFileMenuItemsProps {
  agentId: string;
  definition: AgentDefinitionInfo;
  /** Open the definition in a new tab; `onOpened` gets the tab's id. */
  onOpen: (def: AgentDefinitionInfo, onOpened?: (tabId: string) => void) => void;
}

/**
 * "Browse files" and "Open transfer view" on a connection saved on an agent
 * (#7099), when the agent's registry says its session type browses files and
 * the agent's own File browser switch is on (#9472).
 *
 * A persistent definition opens through Start session / Attach new tab, so it
 * offers them only while one of its tabs is open; it is rendered inside the
 * menu, so that is read each time the menu opens.
 */
export function AgentDefFileMenuItems({ agentId, definition, onOpen }: AgentDefFileMenuItemsProps) {
  const { remoteAgents } = useProjectedAgents();
  const globalFileBrowserEnabled = useProjectedSettings().fileBrowserEnabled;
  const agent = remoteAgents.find((a) => a.id === agentId);
  const agentTypes = agent?.capabilities?.connectionTypes;
  const actions = useMemo(
    () =>
      agentDefinitionFileActions(
        definition.sessionType,
        agentTypes ?? [],
        globalFileBrowserEnabled,
        agent
      ),
    [definition.sessionType, agentTypes, globalFileBrowserEnabled, agent]
  );
  const openTab = () => openTabOfAgentDefinition(agentId, definition.id);
  if (definition.persistent && !openTab()) return null;
  const open = (then: (tabId: string) => void) => onOpen(definition, then);
  return (
    <ConnectionFileMenuItems
      actions={actions}
      onBrowseFiles={() => browseFilesOf(openTab(), open)}
      onOpenTransferView={() => openTransferViewOf(openTab(), open)}
      testIdPrefix="context-agent-def"
    />
  );
}
