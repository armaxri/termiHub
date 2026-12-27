import React, { forwardRef } from "react";
import { CheckCircle2, Info } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import "./Callout.css";

/**
 * The callout's tone (#9675): a quiet note that changes no risk (`neutral`),
 * a fact worth knowing (`info`), a confirmed good state (`success`), something
 * the user should weigh before going on (`warning`), and something that stops
 * the action or failed (`danger`).
 */
export type CalloutTone = "neutral" | "info" | "success" | "warning" | "danger";

/** The element a callout renders as: a block, a list row, or a section. */
export type CalloutElement = "div" | "li" | "section";

/**
 * The default glyph of each tone; a warning or failure never differs by colour
 * alone. The warning and failure glyphs come from the meaning map and carry
 * their meaning's tone class (#8238).
 */
function defaultIcon(tone: CalloutTone): React.ReactElement {
  switch (tone) {
    case "warning":
      return <MEANING_ICONS.warning className={MEANING_TONE_CLASS.warning} aria-hidden />;
    case "danger":
      return <MEANING_ICONS.failure className={MEANING_TONE_CLASS.failure} aria-hidden />;
    case "success":
      return <CheckCircle2 aria-hidden />;
    default:
      return <Info aria-hidden />;
  }
}

/** Props of {@link Callout}. */
export interface CalloutProps extends Omit<React.HTMLAttributes<HTMLElement>, "title" | "role"> {
  tone: CalloutTone;
  /**
   * The glyph, drawn at the one callout icon size (`--icon-md`) and in the
   * tone's colour. Defaults to the tone's meaning icon.
   */
  icon?: React.ReactNode;
  /** The heading: what this is about, in a few words. Optional. */
  title?: React.ReactNode;
  /** The body: a line of text, a list, a checkbox the dialog waits on. */
  children?: React.ReactNode;
  /** Buttons under the body, primary first. */
  actions?: React.ReactNode;
  /**
   * The strongest callout in its dialog (an update asking for more access,
   * #6475): a thick edge in the tone's colour.
   */
  emphasis?: boolean;
  /**
   * `status` for a state that appears while the dialog is open, `alert` for a
   * refusal the user must notice now. Default: no live role.
   */
  role?: "status" | "alert" | "note";
  /** The element to render as; `li` inside a list of callouts. */
  as?: CalloutElement;
  /** The icon slot's test id. */
  iconTestId?: string;
  "data-testid"?: string;
}

/**
 * The one in-dialog callout (#9675): a tinted box with a meaning icon, an
 * optional title, a body and optional actions, inside a dialog, a settings
 * page or a detail panel. Every warning, info or refusal box in a dialog
 * draws it, so they share one tint per tone, one padding, one icon size and
 * one title weight. Colours and spacing are tokens only (`Callout.css`); the
 * tints are the ones `PaneNotice` uses (a 12% status mix, a 30% status edge).
 *
 * A notice about a whole pane's session is a `PaneNotice`; an action's result
 * beside its button is an `InlineStatus`.
 */
export const Callout = forwardRef<HTMLElement, CalloutProps>(function Callout(
  {
    tone,
    icon,
    title,
    children,
    actions,
    emphasis = false,
    role,
    as = "div",
    iconTestId,
    className,
    ...rest
  },
  ref
) {
  const Tag = as as React.ElementType;
  const classes = [
    "ui-callout",
    `ui-callout--${tone}`,
    emphasis ? "ui-callout--emphasis" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Tag ref={ref} className={classes} role={role} data-tone={tone} {...rest}>
      <span className="ui-callout__icon" aria-hidden="true" data-testid={iconTestId}>
        {icon ?? defaultIcon(tone)}
      </span>
      <div className="ui-callout__body">
        {title != null && <p className="ui-callout__title">{title}</p>}
        {children != null && children !== false && (
          <div className="ui-callout__text">{children}</div>
        )}
        {actions != null && <div className="ui-callout__actions">{actions}</div>}
      </div>
    </Tag>
  );
});
