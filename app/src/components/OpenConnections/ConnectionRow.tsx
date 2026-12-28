import { Fragment, type ReactNode } from "react";
import { AppWindow, HardDrive } from "lucide-react";
import { Badge, Button, Tooltip, type BadgeTone } from "@/components/ui";
import { CutName, TruncatedText } from "@/components/ui/TruncatedText";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { failingGlyph, failureGlyph } from "@/components/Sidebar/wordMark";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import type { ServiceModel } from "@/utils/serviceModel";
import { serviceStateLabel } from "@/utils/serviceState";
import { serviceTrafficLine } from "@/utils/serviceTraffic";
import "./OpenConnectionsModal.css";

/*
 * The row Open connections draws for everything it lists, and the Quit and
 * Stop all dialogs draw for the services they stop (#8502, #9040): one row,
 * one look, wherever the same thing is listed.
 */

export type BadgeVariant =
  | "alive"
  | "dead"
  | "connected"
  | "connecting"
  | "reconnecting"
  | "managed"
  | "external"
  | "up"
  | "down"
  | "paused"
  | "stopped"
  | "orphaned"
  | "spawned"
  | "notReachable"
  | "error"
  /** A service that runs but does not work (#8499): amber, with the warning triangle. */
  | "failing";

/**
 * The window that owns a session, resolved from the backend ownership map for
 * the owning-window badge / focus affordance (#1926).
 */
export interface OwningWindow {
  /** The owning window's runtime label (`main`, `win-1`, …). */
  label: string;
  /** Human-readable name, e.g. "Window 2". */
  name: string;
}

export interface ConnectionRowProps {
  icon: ReactNode;
  title: string;
  /** Secondary line of context (e.g. the X display number). */
  detail?: string;
  badge: BadgeVariant;
  /** The badge's word when the row has its own, e.g. a service's state word. */
  badgeLabel?: string;
  /** Why it is in its state: on its own line, up to two lines, all of it on hover. */
  reason?: string;
  /** Extra info rendered between the title and the status badge (e.g. agent version). */
  meta?: ReactNode;
  /**
   * The window owning this row's session (#1926). When set, the row renders a
   * clickable "Window N" chip that focuses that window. Null/undefined for
   * single-window mode or an unclaimed session — the row then shows no chip.
   */
  owningWindow?: OwningWindow | null;
  /** Bring the owning window to the foreground and show the row's tab (#1926, #8683). */
  onFocusWindow?: (label: string) => void | Promise<void>;
  /** When omitted, no per-row kill button is rendered. */
  onKill?: () => void | Promise<void>;
  /** Label for the kill button (defaults to "Kill"). */
  killLabel?: string;
  "data-testid"?: string;
  /** data-testid forwarded to the kill button. */
  killTestId?: string;
  /** Accessible name for the kill button, when the visible label alone is ambiguous. */
  killAriaLabel?: string;
  /**
   * Custom trailing actions, rendered before the kill button. Used by rows that
   * expose more than one teardown intent (e.g. an agent's Disconnect vs
   * Shut down agent, which omit `onKill`) or extra controls alongside Kill (a
   * monitoring row's Pause / interval / Retry, #5277).
   */
  actions?: ReactNode;
  /** Indent the row + show a link badge — a chained companion nested under its parent (#2597). */
  indent?: boolean;
  /** Lines under the name, each on its own line and cut at its end (#6775). */
  lines?: ReactNode[];
  /** The kill button's look: red by default, neutral for a service's Stop (#6775). */
  killVariant?: "danger" | "secondary" | "ghost";
  /** The kill button's icon. */
  killIcon?: ReactNode;
  /**
   * A service row on the shared grid (#9040): its parts sit in the columns of
   * the `oc-service-grid` around it, so its buttons line up with the other rows'.
   */
  grid?: boolean;
  /** A grid row's control cells, given its kill button: {@link ServiceCells}. */
  controls?: (kill: ReactNode) => ReactNode;
}

export function ConnectionRow({
  icon,
  title,
  detail,
  badge,
  badgeLabel,
  reason,
  meta,
  owningWindow,
  onFocusWindow,
  onKill,
  killLabel = "Kill",
  "data-testid": testId,
  killTestId,
  killAriaLabel,
  actions,
  indent = false,
  lines = [],
  killVariant = "danger",
  killIcon,
  grid = false,
  controls,
}: ConnectionRowProps) {
  // The name comes first: the detail beside it gives way, never the name (#6775).
  const titleLine = (
    <span className="oc-row__title">
      <span className="oc-row__name">
        <CutName text={title} tooltip />
      </span>
      {/* Cut at its end, it names itself in the shared tooltip (#9821). */}
      {detail && <TruncatedText className="oc-row__detail">{detail}</TruncatedText>}
    </span>
  );
  const reasonLine = reason && (
    <TruncatedText key="reason" className="oc-row__reason" data-testid="oc-row-reason">
      {reason}
    </TruncatedText>
  );
  // A problem's reason decides the next step: it is the line under the name,
  // before the address and the traffic (#9040).
  const below = PROBLEM_BADGES.has(badge) ? [reasonLine, ...lines] : [...lines, reasonLine];
  const hasBelow = !!reason || lines.length > 0;
  const chip = (
    <Badge
      tone={BADGE_TONE[badge]}
      icon={badgeGlyph(badge)}
      className="oc-row__state"
      data-state={badge}
      data-testid="oc-row-badge"
    >
      {badgeLabel ?? (badge === "notReachable" ? serviceStateLabel(badge).toLowerCase() : badge)}
    </Badge>
  );
  const kill = onKill && (
    <Button
      variant={killVariant}
      size="sm"
      icon={killIcon}
      className="oc-row__kill"
      onClick={() => onKill()}
      aria-label={killAriaLabel}
      data-testid={killTestId}
    >
      {killLabel}
    </Button>
  );
  const className = ["oc-row", grid && "oc-row--grid", indent && "oc-row--indent"]
    .filter(Boolean)
    .join(" ");
  if (grid) {
    // The service grid (#9040): name, chip, lead step, Activity, run control,
    // each in its own column, so each kind of button lines up from row to row.
    // What the row says under its name spans the whole row.
    return (
      <div className={className} data-testid={testId}>
        <span className="oc-row__icon">{icon}</span>
        {titleLine}
        {chip}
        {controls ? controls(kill) : <ServiceCells run={kill} />}
        {hasBelow && <span className="oc-row__main oc-row__below">{below}</span>}
      </div>
    );
  }
  return (
    <div className={className} data-testid={testId}>
      <span className="oc-row__icon">{icon}</span>
      {hasBelow ? (
        <span className="oc-row__main">
          {titleLine}
          {below}
        </span>
      ) : (
        titleLine
      )}
      {meta}
      {owningWindow && (
        <Tooltip content={`Go to its tab in ${owningWindow.name}`} side="top">
          <Button
            variant="ghost"
            size="sm"
            className="oc-row__window"
            icon={<AppWindow size={ICON_SIZE.xs} />}
            onClick={() => onFocusWindow?.(owningWindow.label)}
            aria-label={`Go to its tab in ${owningWindow.name}`}
            data-testid="oc-row-window"
          >
            {owningWindow.name}
          </Button>
        </Tooltip>
      )}
      {chip}
      {actions}
      {kill}
    </div>
  );
}

/**
 * The shared badge's tone for each row state, by meaning (#9683, see
 * docs/design-system.md > Status badges): running is a passed check, ended or
 * failed is a failure, on the way or held back is a warning, a termiHub-owned X
 * server is a mode termiHub runs, a spawned child is worth knowing, the rest
 * are plain facts.
 */
const BADGE_TONE: Record<BadgeVariant, BadgeTone> = {
  alive: "success",
  connected: "success",
  up: "success",
  dead: "danger",
  down: "danger",
  error: "danger",
  connecting: "warning",
  reconnecting: "warning",
  paused: "warning",
  notReachable: "warning",
  orphaned: "warning",
  failing: "warning",
  stopped: "neutral",
  external: "neutral",
  spawned: "info",
  managed: "accent",
};

/** The chips whose row has a problem: its reason comes first (#9040). */
const PROBLEM_BADGES: ReadonlySet<BadgeVariant> = new Set(["error", "failing", "notReachable"]);

/**
 * The glyph a chip carries, as its row's mark does (#9040): the crossed
 * octagon for an error, the triangle for one that runs but fails (#8499). An
 * offline one says its word only, as its row in Services does.
 */
function badgeGlyph(badge: BadgeVariant): ReactNode | undefined {
  if (badge === "failing") return failingGlyph();
  if (badge === "error") return failureGlyph(MEANING_TONE_CLASS.failure);
  return undefined;
}

/** The three control cells of a service row (#9040): its lead step, its Activity, its run control. */
export function ServiceCells({
  lead,
  activity,
  run,
  more,
}: {
  /** The step that makes it work, the one bordered button, then any quieter steps. */
  lead?: ReactNode;
  /** Its Activity. */
  activity?: ReactNode;
  /** Stop, Stop when back or Retry. */
  run?: ReactNode;
  /** Any further quiet steps: on their own line under what the row says. */
  more?: ReactNode;
}) {
  return (
    <>
      <span className="oc-row__lead" data-testid="oc-row-lead">
        {lead}
      </span>
      <span className="oc-row__activity" data-testid="oc-row-activity">
        {activity}
      </span>
      <span className="oc-row__run" data-testid="oc-row-run">
        {run}
      </span>
      {more && <span className="oc-row__more">{more}</span>}
    </>
  );
}

/**
 * What a service row says under its name, as its row in Services does (#6775):
 * the machine, the address and who reaches it, then the traffic. Each is one
 * line that is cut at its end; its title has all of it.
 */
export function serviceLines(model: ServiceModel | undefined): ReactNode[] {
  if (!model) return [];
  const { address, machine, counters } = model;
  // An address that opens only on another machine is named by it.
  const onlyOn = address?.copy ? address.on : undefined;
  // "Anyone on your network can upload" says who reaches it, too.
  const reach =
    model.risk !== undefined && address?.copy !== undefined
      ? model.risk
      : onlyOn
        ? onlyOn === machine
          ? undefined
          : address?.reach
        : address?.reach;
  const where = [machine, address?.copy, reach].filter((part): part is string => !!part);
  const lines: ReactNode[] = [];
  if (where.length > 0) {
    // The address is never cut (#8420): the machine and who reaches it give way.
    lines.push(
      <span key="where" className="oc-row__info" data-testid="oc-row-where">
        {machine !== undefined && (
          <HardDrive size={ICON_SIZE.xs} className="oc-row__info-icon" aria-hidden="true" />
        )}
        <span className="oc-row__info-parts">
          {where.map((part, index) => (
            <Fragment key={index}>
              {index > 0 && <span className="oc-row__info-sep"> · </span>}
              {part === address?.copy ? (
                <span className="oc-row__info-address">{part}</span>
              ) : (
                // A part that gives way names itself in the shared tooltip (#9821).
                <TruncatedText className="oc-row__info-text">{part}</TruncatedText>
              )}
            </Fragment>
          ))}
        </span>
      </span>
    );
  }
  if (counters) {
    const text = serviceTrafficLine({
      bytesSent: counters.sent,
      bytesReceived: counters.received,
      activeConnections: counters.active,
      totalConnections: counters.total,
    });
    lines.push(
      <span key="traffic" className="oc-row__info" data-testid="oc-row-traffic">
        <TruncatedText className="oc-row__info-text">{text}</TruncatedText>
      </span>
    );
  }
  return lines;
}
