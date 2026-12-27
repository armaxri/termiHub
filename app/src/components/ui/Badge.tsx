import React, { forwardRef } from "react";
import "./ui.css";

/**
 * The tone of a {@link Badge}, chosen by what the badge means, never by the
 * colour a screen used to draw (#9674):
 *
 * - `neutral` — a plain fact or state: "plugin", "Remote", "Default", "Changed",
 *   a version, a count. The default.
 * - `info` — something worth knowing or a recommendation: "Recommended", "FTP".
 * - `accent` — a mode the user switched on that changes what an action does:
 *   "sudo", an agent update in progress.
 * - `success` — a check that passed: "Compatible", "Up to date".
 * - `warning` — a limit or a pending action: "Read-only", "View only",
 *   "Native", "restart required", "Reconnecting…", an update available.
 * - `danger` — a failure or something urgent: "Security", "Connection failed",
 *   an incompatible agent.
 *
 * A tone that carries meaning keeps its glyph or its word, so the tone is never
 * told by colour alone.
 */
export type BadgeTone = "neutral" | "info" | "accent" | "success" | "warning" | "danger";

/** Every {@link BadgeTone}, for tests and galleries. */
export const BADGE_TONES: readonly BadgeTone[] = [
  "neutral",
  "info",
  "accent",
  "success",
  "warning",
  "danger",
];

/** Props for the shared {@link Badge} primitive. */
export interface BadgeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> {
  /** The badge's word(s). */
  children?: React.ReactNode;
  /** What the badge means; picks its colours (default `neutral`). */
  tone?: BadgeTone;
  /** Optional leading glyph (an `ICON_SIZE.xs` lucide icon), hidden from assistive technology. */
  icon?: React.ReactNode;
  /** Monospace text, for a version or a code such as `v0.1.0`. */
  mono?: boolean;
  /** Test hook forwarded to the badge element. */
  "data-testid"?: string;
}

/**
 * A small read-only status tag beside a name (#9674): "plugin", "Security",
 * "Recommended", "Read-only", "Changed", "Default", "View only", a version.
 * One rule (`.ui-badge` in `ui.css`) draws every one of them with the same
 * radius, padding and weight; only the {@link BadgeTone} changes the colours.
 *
 * It is not a control: it has no hover and no pointer cursor. Pass `tabIndex={0}`
 * only when it carries a tooltip a keyboard user must reach. For a toggle or an
 * access summary with a struck-through "not allowed" state, use `Chip`.
 */
export const Badge = forwardRef<HTMLSpanElement, BadgeProps>(function Badge(
  { children, tone = "neutral", icon, mono = false, className, ...rest },
  ref
) {
  const classes = ["ui-badge", `ui-badge--${tone}`];
  if (mono) classes.push("ui-badge--mono");
  if (className) classes.push(className);
  return (
    <span ref={ref} className={classes.join(" ")} {...rest}>
      {icon && (
        <span className="ui-badge__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      {children}
    </span>
  );
});
