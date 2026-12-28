import { Keyboard, Radio } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { Tooltip } from "@/components/ui/Tooltip";
import { broadcastBadgeLabel, type BroadcastCue } from "@/utils/broadcastRole";

/** Props for {@link BroadcastRoleBadge}. */
export interface BroadcastRoleBadgeProps {
  /** The tab's broadcast role and what it names. */
  cue: BroadcastCue;
  /** The badge's test id. */
  testId?: string;
  /** An extra class for the surface's placement (the tab's `tab__broadcast-badge`). */
  className?: string;
  /** Hide it from assistive tech when the row around it already says the role. */
  decorative?: boolean;
}

/**
 * The one broadcast-role badge (#9114), drawn on a tab and on each status-bar
 * member row so the two always look alike:
 * - source: Radio plus a keyboard, "what you type here goes to N terminals";
 * - target: the plain Radio, "Receives broadcast input from “source”";
 * - target not connected: the Radio muted and struck through, "input is not sent".
 *
 * Renders nothing for the `none` role.
 */
export function BroadcastRoleBadge({
  cue,
  testId,
  className,
  decorative = false,
}: BroadcastRoleBadgeProps) {
  if (cue.role === "none") return null;
  const label = broadcastBadgeLabel(cue);
  const badge = (
    <span
      className={`broadcast-role-badge broadcast-role-badge--${cue.role}${className ? ` ${className}` : ""}`}
      data-role={cue.role}
      data-testid={testId}
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      <span className="broadcast-role-badge__radio">
        <Radio size={ICON_SIZE.xs} aria-hidden />
      </span>
      {cue.role === "source" && <Keyboard size={ICON_SIZE.xs} aria-hidden />}
    </span>
  );
  // Its words in the shared tooltip (#9751), never a native title.
  return decorative ? (
    badge
  ) : (
    <Tooltip content={label} side="bottom">
      {badge}
    </Tooltip>
  );
}
