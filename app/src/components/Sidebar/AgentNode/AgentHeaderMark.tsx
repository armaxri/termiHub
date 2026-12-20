import { Spinner, StatusDot } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAgentUpdateMarker } from "@/components/AgentUpdateBanner";
import { TreeRowMark } from "@/components/Sidebar/TreeListRow";
import { failureMark, updateMark, warningMark, wordMark } from "@/components/Sidebar/wordMark";
import { connectionStateWord } from "@/utils/connectionStateCopy";
import type { AgentUpdateState } from "@/utils/agentVersion";
import { t } from "@/i18n/catalog";
import type { AgentHeaderView } from "./agentHeaderTypes";

/**
 * Which look an agent header's one mark has (#8251, #8256): a spinner, the
 * failure mark (a failed connect, or an agent that needs an update before it
 * works), "Offline", the warning triangle (an unverified install), the amber
 * update dot (an update offered or waiting), or the running green.
 */
export type AgentHeaderMarkKind =
  | "busy"
  | "failed"
  | "offline"
  | "required"
  | "warning"
  | "update"
  | "connected";

/** An agent header's one mark: its look and what it says (tooltip, accessible name). */
export interface AgentHeaderMarkState {
  kind: AgentHeaderMarkKind;
  /** The mark's tooltip and accessible name: the row tooltip's state line too. */
  text: string;
}

/** What an offered update says on the row: the plugin row's words (#8256). */
const UPDATE_AVAILABLE = "Update available";

/**
 * What an agent that must be updated says: why, and the next step (#8268). It
 * does not work with this termiHub until it is, so it is a failure, red as
 * `AgentVersionBadge` draws it.
 */
const UPDATE_REQUIRED =
  "Update required: this agent does not work with this termiHub. Update the agent to use it";

/** What decides an agent header's mark. */
export interface AgentHeaderMarkInput {
  view: Pick<AgentHeaderView, "isConnected" | "rowPresentation" | "setupElapsed">;
  /** The agent was installed from a binary no termiHub key verified (#7776). */
  unverified: boolean;
  /** The agent's version check (#1347). */
  updateState: AgentUpdateState;
  /** A staged or waiting self-update (#5821), what its marker says. */
  stagedUpdate: string | null;
}

/**
 * The one mark after an agent's name (#8251), as every list's row shows its
 * state: a spinner while it connects, reconnects or installs; the failure mark
 * when the last connect failed or the link dropped; "Offline" while it is not
 * connected (as its line in Services says). A connected agent then shows, the
 * most urgent first (#8256): the failure mark when it needs an update before it
 * works ("Update required", red as its version badge), the warning triangle
 * for an unverified install, the amber update dot when an update is offered or
 * waits (as a plugin row's update); else the running green. The mark's text
 * lists every line that applies.
 */
export function agentHeaderMarkState({
  view,
  unverified,
  updateState,
  stagedUpdate,
}: AgentHeaderMarkInput): AgentHeaderMarkState {
  const { rowPresentation, setupElapsed } = view;
  if (rowPresentation.tone === "connecting") {
    const elapsed = rowPresentation.action === "installing" ? setupElapsed?.elapsed : undefined;
    return { kind: "busy", text: [rowPresentation.label, elapsed].filter(Boolean).join(" ") };
  }
  if (!view.isConnected) {
    if (rowPresentation.tone === "disconnected") {
      return { kind: "failed", text: rowPresentation.label };
    }
    // "Offline · Agent not installed"; a plain "Not connected" says no more than the word.
    const plain = rowPresentation.label === connectionStateWord("notConnected");
    return {
      kind: "offline",
      text: wordMark("treeRow.mark.offline", plain ? null : rowPresentation.label).text,
    };
  }
  const required = updateState === "incompatible";
  const update = updateState === "update-available" || !!stagedUpdate;
  const lines = [
    required ? UPDATE_REQUIRED : null,
    unverified ? t("agent.unverified.description") : null,
    updateState === "update-available" ? UPDATE_AVAILABLE : null,
    stagedUpdate,
  ].filter((line): line is string => !!line);
  const text = lines.join(" · ");
  if (required) return { kind: "required", text };
  if (unverified) return { kind: "warning", text };
  if (update) return { kind: "update", text };
  return { kind: "connected", text: rowPresentation.label };
}

/** Props of {@link AgentHeaderMark}. */
export interface AgentHeaderMarkProps {
  agentId: string;
  state: AgentHeaderMarkState;
}

/**
 * The agent header's {@link TreeRowMark}, drawn through the shared marks:
 * `wordMark()`, `failureMark()`, `warningMark()`, `updateMark()` (a plugin
 * row's update dot), or the spinner and the running dot every list shows.
 */
export function AgentHeaderMark({ agentId, state }: AgentHeaderMarkProps) {
  const testId = `agent-state-${agentId}`;
  const data = { "data-mark": state.kind };
  switch (state.kind) {
    case "busy":
      return (
        <TreeRowMark text={state.text} tone="strong" testId={testId} dataAttributes={data}>
          <Spinner size={ICON_SIZE.xs} label={null} />
        </TreeRowMark>
      );
    case "failed":
    case "required":
      return <TreeRowMark {...failureMark(state.text)} testId={testId} dataAttributes={data} />;
    case "offline":
      return (
        <TreeRowMark
          {...wordMark("treeRow.mark.offline", state.text)}
          testId={testId}
          dataAttributes={data}
        />
      );
    case "warning":
      return <TreeRowMark {...warningMark(state.text)} testId={testId} dataAttributes={data} />;
    case "update":
      return <TreeRowMark {...updateMark(state.text)} testId={testId} dataAttributes={data} />;
    case "connected":
      return (
        <TreeRowMark text={state.text} tone="success" testId={testId} dataAttributes={data}>
          <StatusDot tone="connected" size="sm" ariaHidden />
        </TreeRowMark>
      );
  }
}

/** {@link useAgentUpdateMarker}'s words, or `null`: the staged update the mark names. */
export function useAgentStagedUpdate(agentId: string, connected: boolean): string | null {
  const marker = useAgentUpdateMarker(agentId);
  return connected && marker ? marker.label : null;
}
