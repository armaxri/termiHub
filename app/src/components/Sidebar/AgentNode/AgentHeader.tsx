import { useState, useRef } from "react";
import type { ReorderRow } from "@/hooks/useListReorder";
import { ChevronDown, ChevronRight, Server } from "lucide-react";
import {
  StatusDot,
  Tooltip,
  TooltipLines,
  ContextMenuRoot,
  ContextMenuTrigger,
} from "@/components/ui";
import { RemoteAgentDefinition } from "@/types/connection";
import { AgentVersionBadge } from "@/components/AgentVersionBadge/AgentVersionBadge";
import { treeRowKeyShortcuts } from "@/utils/treeRowKeys";
import { TwoLineName } from "@/components/ui/TwoLineName";
import type { MatchRange } from "@/utils/textHighlight";
import { rowTooltipDescription } from "@/components/SidebarListItem/rowTooltip";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { ROW_REVEAL_CLASS } from "@/components/ui/rowState";
import { AGENT_TOGGLE_CLASS, AGENT_TOOLTIP_GAP, distanceToHeaderEnd } from "./agentHeaderHelpers";
import { MarkedText } from "./MarkedText";
import type { AgentHeaderActions, AgentHeaderView } from "./agentHeaderTypes";
import { AgentHeaderInlineActions } from "./AgentHeaderInlineActions";
import { AgentHeaderMenu } from "./AgentHeaderMenu";
import { AgentStatusMarkers } from "./AgentStatusMarkers";
import type { AgentUpdateState } from "@/utils/agentVersion";

/** Props of {@link AgentHeader}. */
export interface AgentHeaderProps {
  agent: RemoteAgentDefinition;
  /** The agent row's drag handle, from the shared reorder row (#7906). */
  dragAttributes: ReorderRow["attributes"];
  dragListeners: ReorderRow["listeners"];
  /** The shared reorder look of the header (dragging / drop line), #7906. */
  reorderClassName?: string;
  /** Row-action and reorder keys on the header (#5181, #4641). */
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  /** The header's hover help: the name, then address and version (#5770). */
  headerTooltipLines: string[];
  /** What the filter matched in the agent's name, or else its description (#6848). */
  agentNameHighlight: MatchRange | null;
  agentDescriptionHighlight: MatchRange | null;
  agentUpdateState: AgentUpdateState;
  agentVersion: string | undefined;
  view: AgentHeaderView;
  actions: AgentHeaderActions;
}

/**
 * An agent's header row: the toggle (state, name, description, compact
 * markers), the actions at its end, and its context menu.
 */
export function AgentHeader({
  agent,
  dragAttributes: attributes,
  dragListeners: listeners,
  reorderClassName,
  onKeyDown: handleHeaderKeyDown,
  headerTooltipLines,
  agentNameHighlight,
  agentDescriptionHighlight,
  agentUpdateState,
  agentVersion,
  view,
  actions,
}: AgentHeaderProps) {
  const { rowPresentation, isConnected } = view;
  const { toggleRemoteAgent } = actions;
  const headerTextRef = useRef<HTMLSpanElement | null>(null);
  const [headerTooltipOffset, setHeaderTooltipOffset] = useState(AGENT_TOOLTIP_GAP);
  const Chevron = agent.isExpanded ? ChevronDown : ChevronRight;
  return (
    <ContextMenuRoot>
      <ContextMenuTrigger asChild>
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- dnd-kit's spread attributes make this a focusable role="button" drag handle; the handler serves it and its toggle */}
        <div
          // The shared row-action reveal (#7915) shows the "+" on hover and
          // focus (#8042).
          className={`connection-list__group-header connection-list__group-header--agent ${ROW_REVEAL_CLASS}${reorderClassName ? ` ${reorderClassName}` : ""}`}
          data-testid={`agent-header-${agent.id}`}
          // The tooltip's details for keyboard and screen-reader users; the
          // name is the header's own text (#6466).
          aria-description={rowTooltipDescription(headerTooltipLines.slice(1))}
          {...attributes}
          {...listeners}
          onKeyDown={handleHeaderKeyDown}
        >
          {/* One row: the toggle (state, name, description, compact markers)
              plus the agent's actions as icons at its end — Connect,
              Reconnect, Set up agent or Cancel; "+" and "…" once connected
              (#5702 #5851). The name takes the free width. */}
          <div
            className={`connection-list__group-row${agent.description ? " connection-list__group-row--described" : ""}`}
          >
            <button
              className={AGENT_TOGGLE_CLASS}
              onClick={() => toggleRemoteAgent(agent.id)}
              aria-keyshortcuts={treeRowKeyShortcuts({ rename: true, delete: true })}
            >
              <Chevron size={ICON_SIZE.md} className="connection-tree__chevron" />
              <StatusDot
                tone={rowPresentation.tone}
                size="sm"
                label={rowPresentation.label}
                title={rowPresentation.label}
                testId={`agent-state-${agent.id}`}
              />
              <Server size={ICON_SIZE.sm} />
              {/* The name and the user's description (#5770) share one text
                  column, so the description starts exactly under the name,
                  like a connection row's (#5851). */}
              <Tooltip
                side="right"
                align="start"
                sideOffset={headerTooltipOffset}
                onOpenChange={(open) => {
                  if (open) setHeaderTooltipOffset(distanceToHeaderEnd(headerTextRef.current));
                }}
                data-testid={`agent-header-tooltip-${agent.id}`}
                content={<TooltipLines lines={headerTooltipLines} />}
              >
                <span
                  ref={headerTextRef}
                  className="connection-list__group-text"
                  // Its tooltip starts with the full name (#6413, #6466).
                  data-full-text-tooltip=""
                >
                  {/* Whole words on the first line, only the second cut, in
                      its middle (#6413, #6439); the tooltip names it. */}
                  <TwoLineName
                    className="connection-list__group-title"
                    data-testid={`agent-name-${agent.id}`}
                    text={agent.name}
                    highlight={agentNameHighlight}
                  />
                  {agent.description && (
                    <span
                      className="connection-list__group-description"
                      data-testid={`agent-description-${agent.id}`}
                    >
                      <MarkedText text={agent.description} match={agentDescriptionHighlight} />
                    </span>
                  )}
                </span>
              </Tooltip>
              {/* The version is in the tooltip; the badge shows only when
                  the agent needs attention (#5770). */}
              {agentUpdateState !== "up-to-date" && (
                <AgentVersionBadge
                  version={agentVersion}
                  state={agentUpdateState}
                  data-testid={`agent-version-badge-${agent.id}`}
                />
              )}
              {/* Installed from a binary no termiHub key verified (#7776),
                  and a staged self-update: only a marker on the row; the
                  words and the action are in the strip under it (#5821).
                  Both merge into one marker in a narrow row (#8042). */}
              <AgentStatusMarkers
                agentId={agent.id}
                unverified={agent.unverifiedInstall === true}
                showUpdate={isConnected}
              />
            </button>
            <AgentHeaderInlineActions agent={agent} view={view} actions={actions} />
          </div>
        </div>
      </ContextMenuTrigger>

      <AgentHeaderMenu agent={agent} view={view} actions={actions} />
    </ContextMenuRoot>
  );
}
