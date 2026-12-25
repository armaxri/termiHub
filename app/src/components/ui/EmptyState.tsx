import React from "react";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { Spinner } from "./Spinner";
import "./ui.css";

/**
 * Visual density of an {@link EmptyState}:
 *  - `inline` — a compact, left-aligned muted line for list/sidebar/dialog
 *    empties (the most common case).
 *  - `panel`  — a centred, dashed-border box for "nothing configured yet"
 *    settings panels.
 *  - `card`   — a large centred call-to-action card (icon badge + title +
 *    description + actions), e.g. an empty window.
 *  - `sidebar` — the one first-use empty of a sidebar area (#6579): icon,
 *    "No <things> yet", one purpose sentence, one primary button. Use it via
 *    `SidebarEmptyState`, which fixes the slots, never directly.
 */
export type EmptyStateVariant = "inline" | "panel" | "card" | "sidebar";

/**
 * Props for the shared {@link EmptyState} primitive — the single home for
 * "empty list", "no results", and inline "loading…" placeholders.
 */
export interface EmptyStateProps {
  /** Primary message. When {@link loading} is set and omitted, defaults to `"Loading…"`. */
  title?: React.ReactNode;
  /** Optional secondary line under the title. */
  description?: React.ReactNode;
  /** Optional leading icon (a lucide element). Rendered in an icon badge in the `card` variant. */
  icon?: React.ReactNode;
  /**
   * The meaning the icon carries (#8242). An empty state draws its icon in
   * `--text-secondary`, so a failure octagon or a warning triangle passed as
   * {@link icon} would read as a neutral glyph; with `tone` set, the icon takes
   * its meaning's tone class (`MEANING_TONE_CLASS`, the one way every surface
   * tones it): the failure red, the warning amber. The title and description
   * keep their colours.
   */
  tone?: keyof typeof MEANING_TONE_CLASS;
  /** Optional action slot (typically a `Button`), shown below the text. */
  action?: React.ReactNode;
  /** Render a {@link Spinner} in place of the icon and treat this as a loading placeholder. */
  loading?: boolean;
  /** Visual density. Defaults to `inline`. */
  variant?: EmptyStateVariant;
  /**
   * Announce the state when it appears (#8591). Off by default: a persistent
   * empty card or list placeholder is not a live region. Opt in only for a
   * state that is the result of something the user did, such as a search or
   * filter with no matches, or a load that failed. `true` makes it a polite
   * `status`; `"alert"` an assertive `alert` (a failure that blocks the task).
   *
   * Only the title and description are announced, never the actions: with no
   * actions the wrapper is the live region; with actions the live role sits on
   * the text block (`ui-empty__text`, laid out with `display: contents`), so
   * the buttons stay out of the announcement.
   */
  announce?: boolean | "alert";
  /** Extra class for layout tweaks at the call site. */
  className?: string;
  /** Test hook forwarded to the wrapper element. */
  "data-testid"?: string;
}

/**
 * The single shared empty-/loading-state primitive. Replaces the per-component
 * `__empty` markup + class scattered across lists, panels, and dialogs with one
 * token-driven, consistently-structured component.
 *
 * All three variants share the same slots (icon/spinner, title, description,
 * action); the `variant` only changes density and alignment so a migrated site
 * stays visually close to what it had.
 */
export function EmptyState({
  title,
  description,
  icon,
  tone,
  action,
  loading = false,
  variant = "inline",
  announce = false,
  className,
  "data-testid": dataTestId,
}: EmptyStateProps): React.ReactElement {
  const resolvedTitle = title ?? (loading ? "Loading…" : null);
  const liveRole = announce === "alert" ? "alert" : announce ? "status" : undefined;
  // The actions never join the announcement (#8591): with actions the live
  // role moves from the wrapper to the text block.
  const textRole = action != null ? liveRole : undefined;
  const wrapperRole = action != null ? undefined : liveRole;
  const classes = ["ui-empty", `ui-empty--${variant}`, className ?? ""].filter(Boolean).join(" ");

  const leading = loading ? (
    <Spinner size={variant === "card" ? "lg" : "sm"} label={null} className="ui-empty__spinner" />
  ) : tone && React.isValidElement<{ className?: string }>(icon) ? (
    React.cloneElement(icon, {
      className: [icon.props.className, MEANING_TONE_CLASS[tone]].filter(Boolean).join(" "),
    })
  ) : (
    icon
  );

  const text = (
    <>
      {resolvedTitle != null && <p className="ui-empty__title">{resolvedTitle}</p>}
      {description != null && <p className="ui-empty__description">{description}</p>}
    </>
  );

  return (
    <div className={classes} role={wrapperRole} data-testid={dataTestId}>
      {leading != null && (
        <div className="ui-empty__icon" data-tone={loading ? undefined : tone}>
          {leading}
        </div>
      )}
      {textRole != null ? (
        <div className="ui-empty__text" role={textRole}>
          {text}
        </div>
      ) : (
        text
      )}
      {action != null && <div className="ui-empty__actions">{action}</div>}
    </div>
  );
}
