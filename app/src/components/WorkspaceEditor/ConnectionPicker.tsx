import { useState, useMemo, useId, useRef } from "react";
import {
  Modal,
  SearchInput,
  EmptyState,
  PickList,
  PickOption,
  PickOptionFolder,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { WorkspaceTabDef } from "@/types/workspace";
import { itemMatchesQuery } from "@/hooks/useListFilter";
import { groupConnectionsByFolder } from "@/utils/connectionFolderGroups";
import type { RemoteAgentDefinition, SavedConnection } from "@/types/connection";
import type { ConnectionConfig } from "@/types/terminal";
import type { AgentDefinitionInfo } from "@/services/api";
import { useComboboxListNav } from "@/hooks/useComboboxListNav";
import { ConnectionIcon, ConnectionTypeIcon, FolderIcon } from "@/utils/connectionIcons";
import { connectionConfigHost } from "@/utils/connectionConfigFields";
import { useConnectionTypeName } from "@/utils/connectionTypeDisplayName";
import { connectionStateWord } from "@/utils/connectionStateCopy";
import { AGENT_ROW_ACTIONS } from "@/components/Sidebar/AgentNode/agentRowAction";
import { requestAgentRowAction } from "@/components/Sidebar/AgentNode/agentRowRequest";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";
import { useStickyHeadPadding } from "@/components/ui/useStickyHeadPadding";

interface ConnectionPickerProps {
  onSelect: (tab: WorkspaceTabDef) => void;
  onCancel: () => void;
}

/** One selectable option, in display order (the keyboard navigation order). */
type PickerOption =
  | {
      /** Stable key, also the suffix of the option's DOM id. */
      key: string;
      /** The tab the option adds when chosen. */
      tab: WorkspaceTabDef;
    }
  | {
      key: string;
      /** An offline agent's Connect: picking it connects the agent in place. */
      connectAgentId: string;
    };

/** One remote agent as the picker lists it: its matching definitions. */
interface ListedAgent {
  agent: RemoteAgentDefinition;
  defs: AgentDefinitionInfo[];
}

/** The name the inline Local shell row goes by, and is searched by. */
const LOCAL_SHELL = "Local shell";

/** The inline Local shell's config: a new shell on this computer. */
const LOCAL_SHELL_CONFIG: ConnectionConfig = { type: "local", config: {} };

/** The config the sidebar draws an agent definition's glyph from. */
function agentDefIconConfig(def: AgentDefinitionInfo): ConnectionConfig {
  return { type: "remote-session", config: { sessionType: def.sessionType } };
}

/** Whether an agent is on its way up: connecting or reconnecting. */
function isAgentPending(agent: RemoteAgentDefinition): boolean {
  return agent.connectionState === "connecting" || agent.connectionState === "reconnecting";
}

/**
 * The workspace layout designer's "Add Connection" picker (#9946): a Local
 * shell, saved connections (grouped by folder through the shared
 * {@link groupConnectionsByFolder}, searched like the sidebar: name,
 * description, host or folder name), and per-agent connection definitions.
 *
 * Every row is the shared single-select pick row ({@link PickOption}): the
 * connection's glyph as the sidebar draws it, its name, its kind's display
 * name and its host. Folders and agents are the shared folder row
 * ({@link PickOptionFolder}): icon, name, their rows indented. Local shell is
 * searched like any other row. An agent that is not connected offers Connect,
 * which asks its sidebar row to connect it, as the palette does; its
 * definitions appear here once it is up.
 *
 * Built on the shared {@link Modal}, which supplies the
 * dialog role and name, the focus trap, Escape-to-close and focus restore. The
 * search box is an ARIA combobox that drives a listbox through
 * `aria-activedescendant`: focus stays in the search box while ArrowUp/ArrowDown
 * move the active option and Enter picks it. The picker holds no unsaved input
 * beyond the query, so it is not dirty-tracked.
 */
export function ConnectionPicker({ onSelect, onCancel }: ConnectionPickerProps) {
  const { connections, folders } = useProjectedConnections();
  const { remoteAgents, agentDefinitions } = useProjectedAgents();
  const typeName = useConnectionTypeName();
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // The active option scrolls in below the pinned search (#10273).
  // The dialog body mounts in a portal after the first layout: found by callback ref.
  const [picker, setPicker] = useState<HTMLDivElement | null>(null);
  useStickyHeadPadding(picker, ".connection-picker__search");
  const baseId = useId();
  const term = search.trim();

  // The shared folder grouping and search (#9305): the automation / schedule
  // connection picker groups and matches the same way.
  const grouped = useMemo(
    () => groupConnectionsByFolder(folders, connections, search),
    [folders, connections, search]
  );

  const showLocalShell = itemMatchesQuery(LOCAL_SHELL, (name) => [name], term);

  // An agent whose name matches brings all of its definitions; otherwise it
  // lists the definitions whose own name matches.
  const listedAgents = useMemo<ListedAgent[]>(() => {
    const listed: ListedAgent[] = [];
    for (const agent of remoteAgents) {
      const defs = agentDefinitions[agent.id] ?? [];
      if (itemMatchesQuery(agent, (a) => [a.name], term)) {
        listed.push({ agent, defs });
        continue;
      }
      const hits = defs.filter((d) => itemMatchesQuery(d, (x) => [x.name], term));
      if (hits.length > 0) listed.push({ agent, defs: hits });
    }
    return listed;
  }, [remoteAgents, agentDefinitions, term]);

  // Every selectable option in display order. The agent notices (connecting /
  // no definitions) are disabled options and are skipped by keyboard navigation.
  const options = useMemo<PickerOption[]>(() => {
    const list: PickerOption[] = [];
    if (showLocalShell) {
      list.push({ key: "inline", tab: { inlineConfig: LOCAL_SHELL_CONFIG, title: LOCAL_SHELL } });
    }
    const addConnection = (conn: SavedConnection) =>
      list.push({ key: `conn-${conn.id}`, tab: { connectionRef: conn.id, title: conn.name } });
    grouped.ungrouped.forEach(addConnection);
    grouped.groups.forEach((group) => group.connections.forEach(addConnection));
    for (const { agent, defs } of listedAgents) {
      if (agent.connectionState === "disconnected") {
        list.push({ key: `agent-connect-${agent.id}`, connectAgentId: agent.id });
        continue;
      }
      if (agent.connectionState !== "connected") continue;
      for (const def of defs) {
        list.push({
          key: `agent-${agent.id}-${def.id}`,
          tab: { agentRef: { agentId: agent.id, definitionId: def.id }, title: def.name },
        });
      }
    }
    return list;
  }, [showLocalShell, grouped, listedAgents]);

  const indexByKey = useMemo(() => new Map(options.map((o, i) => [o.key, i])), [options]);
  const nav = useComboboxListNav({
    items: options,
    onSelect: (option) => {
      // Connect the agent the sidebar's way (its row runs its own connect, with
      // its prompts, failure state and toasts); the picker stays open and
      // lists the definitions once the agent is up.
      if ("connectAgentId" in option) requestAgentRowAction(option.connectAgentId, "connect");
      else onSelect(option.tab);
    },
    resetKey: search,
    listId: `${baseId}-listbox`,
    getItemKey: (option) => option.key,
  });

  /** The combobox props of an enabled option. */
  const optionProps = (key: string) => nav.getOptionProps(indexByKey.get(key) ?? -1);

  const connectionRow = (conn: SavedConnection) => (
    <PickOption
      key={conn.id}
      option={optionProps(`conn-${conn.id}`)}
      icon={
        <ConnectionIcon
          config={conn.config}
          customIcon={conn.icon}
          iconColor={conn.iconColor}
          iconEmoji={conn.iconEmoji}
          size={ICON_SIZE.md}
          testId={`connection-picker-item-${conn.id}-glyph`}
        />
      }
      name={conn.name}
      kind={typeName(conn.config.type)}
      details={connectionConfigHost(conn.config) || undefined}
      data-testid={`connection-picker-item-${conn.id}`}
    />
  );

  const agentRows = ({ agent, defs }: ListedAgent) => {
    if (agent.connectionState === "disconnected") {
      const connect = AGENT_ROW_ACTIONS.connect;
      return (
        <PickOption
          option={optionProps(`agent-connect-${agent.id}`)}
          icon={<connect.Icon size={ICON_SIZE.md} aria-hidden />}
          name={connect.label}
          details="Its connections are listed here once it is connected"
          data-testid={`connection-picker-agent-connect-${agent.id}`}
        />
      );
    }
    if (isAgentPending(agent)) {
      return (
        <PickOption
          name={`${connectionStateWord(agent.connectionState === "reconnecting" ? "reconnecting" : "connecting")}…`}
          details="Its connections are listed here once it is connected"
          data-testid={`connection-picker-agent-connecting-${agent.id}`}
        />
      );
    }
    if (defs.length === 0) {
      return (
        <PickOption
          name="No connections saved on this agent"
          data-testid={`connection-picker-agent-empty-${agent.id}`}
        />
      );
    }
    return defs.map((def) => (
      <PickOption
        key={def.id}
        option={optionProps(`agent-${agent.id}-${def.id}`)}
        icon={
          <ConnectionIcon
            config={agentDefIconConfig(def)}
            customIcon={def.icon}
            iconColor={def.iconColor}
            iconEmoji={def.iconEmoji}
            size={ICON_SIZE.md}
          />
        }
        name={def.name}
        kind={typeName(def.sessionType)}
        data-testid={`connection-picker-agent-def-${def.id}`}
      />
    ));
  };

  const hasConnections = grouped.ungrouped.length + grouped.groups.length > 0;
  const hasAgents = listedAgents.length > 0;

  return (
    <Modal
      open
      onOpenChange={(isOpen) => !isOpen && onCancel()}
      title="Add connection"
      anchor="top"
      description="Search, then pick a connection to add as a tab to this panel"
      initialFocusRef={searchRef}
      data-testid="connection-picker"
    >
      <div ref={setPicker} className="connection-picker">
        <SearchInput
          className="connection-picker__search"
          value={search}
          onValueChange={setSearch}
          placeholder={searchPlaceholder("connections")}
          clearLabel="Clear connection search"
          aria-label={searchPlaceholder("connections")}
          {...nav.inputProps}
          aria-expanded
          ref={searchRef}
          data-testid="connection-picker-search"
        />

        <PickList
          {...nav.listboxProps}
          className="connection-picker__list"
          aria-label="Connections"
          data-testid="connection-picker-list"
        >
          {showLocalShell && (
            <PickOption
              option={optionProps("inline")}
              icon={
                <ConnectionIcon
                  config={LOCAL_SHELL_CONFIG}
                  size={ICON_SIZE.md}
                  testId="connection-picker-inline-glyph"
                />
              }
              name={LOCAL_SHELL}
              details="A new shell on this computer"
              data-testid="connection-picker-inline"
            />
          )}

          {grouped.ungrouped.map(connectionRow)}

          {grouped.groups.map((group) => {
            const folder = folders.find((f) => f.id === group.folderId);
            return (
              <PickOptionFolder
                key={group.folderId}
                name={group.label}
                icon={
                  <FolderIcon
                    iconColor={folder?.iconColor}
                    iconEmoji={folder?.iconEmoji}
                    size={ICON_SIZE.sm}
                  />
                }
                data-testid={`connection-picker-folder-${group.folderId}`}
              >
                {group.connections.map(connectionRow)}
              </PickOptionFolder>
            );
          })}

          {hasAgents && (
            <li className="connection-picker__section" role="presentation">
              Remote agents
            </li>
          )}
          {listedAgents.map((listed) => (
            <PickOptionFolder
              key={listed.agent.id}
              name={listed.agent.name}
              icon={<ConnectionTypeIcon type="remote" size={ICON_SIZE.sm} aria-hidden />}
              mark={
                listed.agent.connectionState === "disconnected" ? (
                  <span className="connection-picker__agent-state">
                    {connectionStateWord("notConnected")}
                  </span>
                ) : undefined
              }
              data-testid={`connection-picker-agent-${listed.agent.id}`}
            >
              {agentRows(listed)}
            </PickOptionFolder>
          ))}
        </PickList>

        {!showLocalShell && !hasConnections && !hasAgents && (
          <EmptyState
            announce
            title={noResultsLabel("connections", search)}
            data-testid="connection-picker-empty"
          />
        )}
        {!hasConnections && connections.length > 0 && (showLocalShell || hasAgents) && term && (
          <EmptyState
            announce
            title={noResultsLabel("saved connections", search)}
            data-testid="connection-picker-empty"
          />
        )}
      </div>
    </Modal>
  );
}
