import type { ReactNode } from "react";
import { MenuItem } from "@/components/ui";
import { CutName } from "@/components/ui/TruncatedText";
import { t } from "@/i18n/catalog";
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
  /**
   * Whether the tab is connected, so it can take typed input. Read for a row
   * with no role (an unticked terminal of the custom picker); a member's role
   * already says it.
   */
  connected?: boolean;
  /** The tab's connection type, short ("SSH", "local"); shown after the title. */
  typeLabel?: string;
  /**
   * Choosing the row: show that tab. Given, the row is a menu item (the
   * status-bar list); without it, a list row (the scope dialog).
   */
  onSelect?: () => void;
  /** A list row's leading control (the custom picker's check box). */
  control?: ReactNode;
  /** The id of {@link control}, so the row's text is its label. */
  controlId?: string;
}

/** Whether a row's tab takes typed input: from its role, else from `connected`. */
function rowConnected({ cue, connected }: Pick<BroadcastTargetRowProps, "cue" | "connected">) {
  if (cue.role === "source" || cue.role === "target") return true;
  if (cue.role === "target-offline") return false;
  return connected ?? true;
}

/** The row's state line: its role's words, or plain connection state with no role. */
function rowDescription(cue: BroadcastCue, connected: boolean): string {
  if (cue.role !== "none") return broadcastRoleDescription(cue.role);
  return connected ? t("broadcast.row.target") : t("broadcast.row.notConnected");
}

/**
 * One broadcast member in a list (#9114, #9116): its role badge (the tab's
 * own), title, connection type and what the role means for typed input:
 * "Typing here" for the source, "Connected", or "Not connected: input is not
 * sent" (muted). The status-bar list, the scope dialog's resolved list for
 * every scope, the saved-group summary and the custom picker all render this
 * row, so a member reads the same everywhere.
 */
export function BroadcastTargetRow(props: BroadcastTargetRowProps) {
  const { tabId, title, cue, typeLabel, onSelect, control, controlId } = props;
  const connected = rowConnected(props);
  const description = rowDescription(cue, connected);
  // A row with no role keeps the badge's room, so every title starts alike.
  const badge =
    cue.role === "none" ? (
      <span className="broadcast-role-badge broadcast-role-badge--row" aria-hidden />
    ) : (
      <BroadcastRoleBadge cue={cue} className="broadcast-role-badge--row" decorative />
    );
  const titleNode = (
    <>
      <span className="broadcast-target-row__title">
        <CutName text={title} tooltip />
      </span>
      {typeLabel && <span className="broadcast-target-row__type">{typeLabel}</span>}
    </>
  );
  const common = {
    "data-role": cue.role,
    "data-connected": connected ? "true" : "false",
  };
  const className = `broadcast-target-row${connected ? "" : " broadcast-target-row--offline"}`;

  if (onSelect) {
    return (
      <MenuItem
        icon={badge}
        description={description}
        onSelect={onSelect}
        className={className}
        data-testid={`broadcast-status-target-${tabId}`}
        {...common}
      >
        <span className="broadcast-target-row__heading">{titleNode}</span>
      </MenuItem>
    );
  }

  const text = (
    <span className="ui-menu__text broadcast-target-row__text">
      <span className="ui-menu__title broadcast-target-row__heading">{titleNode}</span>
      <span className="ui-menu__description">{description}</span>
    </span>
  );
  return (
    <li
      className={`${className} broadcast-target-row--list`}
      data-testid={`broadcast-scope-target-${tabId}`}
      {...common}
    >
      {control}
      {badge}
      {controlId ? (
        <label htmlFor={controlId} className="broadcast-target-row__label">
          {text}
        </label>
      ) : (
        text
      )}
    </li>
  );
}
