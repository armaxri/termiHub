import { MenuItem } from "@/components/ui";
import { broadcastRoleDescription, type BroadcastCue } from "@/utils/broadcastRole";
import { BroadcastRoleBadge } from "./BroadcastRoleBadge";

/** Props for {@link BroadcastTargetRow}. */
export interface BroadcastTargetRowProps {
  /** The member tab's id (its row's test id). */
  tabId: string;
  /** The member tab's title. */
  title: string;
  /** Its broadcast role and what the badge names. */
  cue: BroadcastCue;
  /** Choosing the row: show that tab. */
  onSelect: () => void;
}

/**
 * One broadcast member in a list (#9114): its role badge (the tab's own),
 * title and what the role means for typed input: "Typing here" for the
 * source, "Connected", or "Not connected: input is not sent".
 */
export function BroadcastTargetRow({ tabId, title, cue, onSelect }: BroadcastTargetRowProps) {
  const connected = cue.role === "source" || cue.role === "target";
  return (
    <MenuItem
      icon={<BroadcastRoleBadge cue={cue} className="broadcast-role-badge--row" decorative />}
      description={broadcastRoleDescription(cue.role)}
      onSelect={onSelect}
      data-testid={`broadcast-status-target-${tabId}`}
      data-role={cue.role}
      data-connected={connected ? "true" : "false"}
    >
      {title}
    </MenuItem>
  );
}
