import React, { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { isFocusUnclaimed } from "@/utils/focusGuard";
import { LiveRegion, type LiveRegionPoliteness } from "./LiveRegion";
import { Tooltip } from "./Tooltip";
import { TOAST_AVOID_PROPS } from "./Toast/toastAvoid";
import { ICON_SIZE } from "./iconSize";
import "./PaneNotice.css";

/**
 * The notice's tint: a calm end or an advisory (`neutral`), a dropped link or
 * a running reconnect (`warning`), a failure (`error`), or the broadcast
 * accent for a note about broadcast input (`broadcast`, #9114).
 */
export type PaneNoticeTone = "neutral" | "warning" | "error" | "broadcast";

/**
 * The icon's colour. Defaults to the notice's tone; a notice may name its own
 * (a finished setup is `success`, a busy one `accent`).
 */
export type PaneNoticeIconTone = PaneNoticeTone | "success" | "accent";

/**
 * The one size of a pane notice's icon (#8040). The icon slot draws every
 * glyph at this size, whatever `size` the caller passed.
 */
export const PANE_NOTICE_ICON_SIZE = ICON_SIZE.md;

/** Props of {@link PaneNotice}. */
export interface PaneNoticeProps {
  tone: PaneNoticeTone;
  /** The status glyph (a lucide icon or the shared `Spinner`), drawn at {@link PANE_NOTICE_ICON_SIZE}. */
  icon: React.ReactNode;
  /** The icon's colour; defaults to {@link tone}. */
  iconTone?: PaneNoticeIconTone;
  /** The heading: what happened, in a few words. */
  heading: React.ReactNode;
  /**
   * A short status on the heading's line, after the heading ("Retrying in 3s ·
   * attempt 2 of 5"). Wraps under it in a narrow pane.
   */
  status?: React.ReactNode;
  /**
   * Props for the status element (a test id). No `title`: a status that needs
   * more words names them in {@link statusTooltip} (#9861).
   */
  statusProps?: Omit<React.HTMLAttributes<HTMLSpanElement>, "title"> & {
    "data-testid"?: string;
  };
  /**
   * More about the status, in the shared tooltip on hover (what
   * happens after the last attempt, a device's full path).
   */
  statusTooltip?: React.ReactNode;
  /** The one line under the heading: why, and what happens next. */
  subheading?: React.ReactNode;
  /** Extra body rows under the subheading (an error box, a form, a note). */
  children?: React.ReactNode;
  /**
   * The actions, primary first. The action that resolves the notice's state
   * is the `primary` button; the rest are `secondary`.
   */
  actions?: React.ReactNode;
  /** Shows the dismiss "x" when given. */
  onDismiss?: () => void;
  /** The dismiss control's accessible name. */
  dismissLabel?: string;
  /** The dismiss control's test id. */
  dismissTestId?: string;
  /**
   * Announce the notice through an always-mounted live region: `assertive`
   * for a failure the user must act on, `polite` for every other state.
   */
  announce?: LiveRegionPoliteness;
  /** Plain-text announcement; defaults to the heading, status and subheading. */
  announcement?: string;
  /** The live region's test id. */
  liveTestId?: string;
  /** Id of a body element that joins the subheading as the description. */
  describedBy?: string;
  /**
   * Move focus to the primary action when the notice appears or its
   * announcement changes (pass the surface's "is the active tab" flag). A body
   * control marked `data-primary-action` wins over the first action. Focus is
   * only taken when nothing else holds it ({@link isFocusUnclaimed}).
   */
  autoFocusPrimaryAction?: boolean;
  /** The root's ref, for a host that measures the notice. */
  rootRef?: React.Ref<HTMLDivElement>;
  /** The root's test id. */
  "data-testid"?: string;
  /**
   * The content's test id: the icon, text and actions, without the dismiss
   * control (what a caller's own notice body was before #8040).
   */
  bodyTestId?: string;
  /** The heading line's test id (the heading and its status). */
  lineTestId?: string;
  /** The notice variant, as `data-variant`. */
  variant?: string;
  /**
   * `pinned` (default): the strip pinned to the top edge of a pane.
   * `inline`: the same notice in a panel's flow, framed on every side (a
   * network tool's failure, #8338).
   * `stacked`: the strip in a pane's column flow, under a toolbar, so several
   * notices stack without covering the content (the file editor, #8665).
   */
  placement?: "pinned" | "inline" | "stacked";
  /** Why the notice shows, as `data-cause`. */
  cause?: string;
  /**
   * Draw the attention pulse (#9117): something the notice explains just
   * happened again (a key typed into a paused terminal was not sent).
   */
  attention?: boolean;
}

/**
 * The one pane notice (#8040): a full-width strip pinned to the top edge of a
 * pane that says what happened to its session and what the user can do. The
 * session-end strip, the view-mode banner, the reconnect strip and the
 * advisory strips (serial, agent forwarding, directory fallback, plugin exit,
 * agent setup) all render through it, so they share one look by construction:
 *
 * - one icon size ({@link PANE_NOTICE_ICON_SIZE}) and one icon column;
 * - the heading in semibold with its status on the same line, the body under it;
 * - the actions in one row on the right, primary first; in a pane too narrow
 *   for the text's readable width beside them, on a row under the text (#8763);
 * - the dismiss "x" last, with a tooltip, when the notice can be dismissed;
 * - a `region` named by its heading, a polite or assertive live region, and a
 *   toast keep-clear zone so a toast never covers its actions.
 *
 * Colours and spacing are tokens only (`PaneNotice.css`).
 */
export function PaneNotice({
  tone,
  icon,
  iconTone,
  heading,
  status,
  statusProps,
  statusTooltip,
  subheading,
  children,
  actions,
  onDismiss,
  dismissLabel = "Dismiss",
  dismissTestId,
  announce,
  announcement,
  liveTestId = "content-overlay-live",
  describedBy,
  autoFocusPrimaryAction = false,
  rootRef,
  "data-testid": dataTestId,
  bodyTestId,
  lineTestId,
  variant,
  cause,
  placement = "pinned",
  attention = false,
}: PaneNoticeProps): React.ReactElement {
  const contentRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const subheadingId = useId();
  const spoken = announcement ?? defaultAnnouncement(heading, status, subheading);

  useEffect(() => {
    if (!autoFocusPrimaryAction) return;
    const body = contentRef.current;
    const primary =
      body?.querySelector<HTMLElement>("[data-primary-action]:not(:disabled)") ??
      actionsRef.current?.querySelector<HTMLElement>("button:not(:disabled)");
    if (!body || !primary || !isFocusUnclaimed(body)) return;
    primary.focus();
    // Re-run when the announced content changes (a new state in the same
    // notice), never on an unchanged re-render.
  }, [autoFocusPrimaryAction, spoken]);

  const describedByIds =
    [subheading != null ? subheadingId : "", describedBy ?? ""].filter(Boolean).join(" ") ||
    undefined;

  return (
    <div
      ref={rootRef}
      className={`ui-pane-notice ui-pane-notice--${tone}${placement === "pinned" ? "" : ` ui-pane-notice--${placement}`}${attention ? " ui-pane-notice--attention" : ""}`}
      data-testid={dataTestId}
      data-variant={variant}
      data-cause={cause}
      data-attention={attention ? "true" : undefined}
      role="region"
      aria-labelledby={headingId}
      aria-describedby={describedByIds}
      {...TOAST_AVOID_PROPS}
    >
      {announce && <LiveRegion message={spoken} politeness={announce} data-testid={liveTestId} />}
      <div ref={contentRef} className="ui-pane-notice__content" data-testid={bodyTestId}>
        <span
          className={`ui-pane-notice__icon ui-pane-notice__icon--${iconTone ?? tone}`}
          aria-hidden="true"
        >
          {icon}
        </span>
        {/* The text and the actions (#8763): the text claims a readable width
            first, so in a narrow pane the actions wrap onto a row under it. */}
        <div className="ui-pane-notice__main">
          <div className="ui-pane-notice__body">
            <p className="ui-pane-notice__line" data-testid={lineTestId}>
              <span id={headingId} className="ui-pane-notice__heading">
                {heading}
              </span>
              {/* A space between, so the line's text reads as one sentence. */}
              {status != null && " "}
              {status != null &&
                (statusTooltip ? (
                  <Tooltip content={statusTooltip} side="bottom">
                    <span {...statusProps} className="ui-pane-notice__status">
                      {status}
                    </span>
                  </Tooltip>
                ) : (
                  <span {...statusProps} className="ui-pane-notice__status">
                    {status}
                  </span>
                ))}
            </p>
            {subheading != null && (
              <p id={subheadingId} className="ui-pane-notice__subheading">
                {subheading}
              </p>
            )}
            {children}
          </div>
          {actions != null && (
            <div ref={actionsRef} className="ui-pane-notice__actions">
              {actions}
            </div>
          )}
        </div>
      </div>
      {onDismiss && (
        <Tooltip content="Dismiss" side="bottom">
          <button
            type="button"
            className="ui-pane-notice__dismiss"
            onClick={onDismiss}
            aria-label={dismissLabel}
            data-testid={dismissTestId}
          >
            <X size={ICON_SIZE.sm} />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** The heading, status and subheading as one sentence-separated string. */
function defaultAnnouncement(
  heading: React.ReactNode,
  status: React.ReactNode,
  subheading: React.ReactNode
): string {
  const parts = [heading, status, subheading].filter(
    (p): p is string => typeof p === "string" && p.length > 0
  );
  return parts.reduce(
    (out, part) => (out ? `${out}${/[.…!?:]$/.test(out) ? " " : ". "}${part}` : part),
    ""
  );
}
