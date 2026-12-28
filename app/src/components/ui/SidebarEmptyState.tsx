import React from "react";
import type { LucideIcon } from "lucide-react";
import { ActionKeyTooltip } from "./ActionKeyTooltip";
import { Button, type ButtonVariant } from "./Button";
import { EmptyState } from "./EmptyState";
import { ICON_SIZE } from "./iconSize";

/** One button of a {@link SidebarEmptyState}. */
export interface SidebarEmptyAction {
  /** Visible label, sentence case ("New workspace"). */
  label: React.ReactNode;
  /** What the button does. */
  onClick: () => void;
  /** Optional leading icon (a lucide element at `ICON_SIZE.sm`). */
  icon?: React.ReactNode;
  /** Test hook for the button. */
  testId?: string;
  /** Disable the button. */
  disabled?: boolean;
  /**
   * Why the step is unavailable (#9739), or `null` while it is available: the
   * button's `disabledReason`, so it stays reachable and says why.
   */
  disabledReason?: string | null;
  /**
   * The bindable command the button runs (`services/keybindings.ts`), if any
   * (#9792): a key bound to it shows in the button's tooltip
   * ({@link ActionKeyTooltip}), as on every other way in to the command.
   */
  action?: string;
}

/** Props for {@link SidebarEmptyState}. */
export interface SidebarEmptyStateProps {
  /**
   * The area's activity-bar icon (the component type, not an element), so the
   * empty area shows the same glyph as the button that opened it. Shown at
   * `ICON_SIZE.md`. Ignored in the {@link compact} form.
   */
  icon: LucideIcon;
  /** "No <things> yet", without a final period. */
  title: string;
  /** One sentence on what the area is for. */
  purpose: React.ReactNode;
  /** The first step, as the one primary button. */
  primaryAction?: SidebarEmptyAction;
  /** At most one other way to start, as a secondary button. */
  secondaryAction?: SidebarEmptyAction;
  /**
   * A quieter way in, shown as a link-styled button under the buttons
   * (Connections: "Import from another tool…", #6578).
   */
  link?: SidebarEmptyAction;
  /**
   * For an area whose first step is a choice between kinds (Services): the
   * list of choices, shown instead of the two buttons.
   */
  choices?: React.ReactNode;
  /**
   * The sub-section form (Remote agents, Monitors, Schedules): no icon, the
   * same title, purpose and buttons, so a group inside a sidebar does not
   * repeat the area's glyph.
   */
  compact?: boolean;
  /** Extra class for layout tweaks at the call site. */
  className?: string;
  /** Test hook for the wrapper. */
  "data-testid"?: string;
}

/**
 * The one first-use empty state for every sidebar area (#6579): the area's
 * icon, "No <things> yet", one sentence on what the area is for, one primary
 * button for the first step, at most one secondary button and an optional
 * link-styled way in under them.
 *
 * Every sidebar area's "nothing here yet" goes through this component, so the
 * pattern cannot drift between call sites. Search-no-results and loading
 * placeholders stay plain {@link EmptyState}s. The rules are written up in
 * `docs/copy-style.md` ("Empty sidebar areas").
 */
export function SidebarEmptyState({
  icon: Icon,
  title,
  purpose,
  primaryAction,
  secondaryAction,
  link,
  choices,
  compact = false,
  className,
  "data-testid": dataTestId,
}: SidebarEmptyStateProps): React.ReactElement {
  const buttons =
    primaryAction || secondaryAction || link ? (
      <>
        {primaryAction && <EmptyActionButton entry={primaryAction} variant="primary" />}
        {secondaryAction && <EmptyActionButton entry={secondaryAction} variant="secondary" />}
        {link && <EmptyActionButton entry={link} variant="ghost" />}
      </>
    ) : null;

  return (
    <EmptyState
      variant="sidebar"
      icon={compact ? undefined : <Icon size={ICON_SIZE.md} aria-hidden />}
      title={title}
      description={purpose}
      action={choices ?? buttons}
      className={[compact ? "ui-empty--sidebar-compact" : "", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      data-testid={dataTestId}
    />
  );
}

/** One button of a {@link SidebarEmptyState}, with its action's bound key (#9792). */
function EmptyActionButton({
  entry,
  variant,
}: {
  entry: SidebarEmptyAction;
  variant: ButtonVariant;
}): React.ReactElement {
  const button = (
    <Button
      variant={variant}
      size="sm"
      icon={entry.icon}
      onClick={entry.onClick}
      disabled={entry.disabled}
      disabledReason={entry.disabledReason}
      data-testid={entry.testId}
    >
      {entry.label}
    </Button>
  );
  return entry.action ? (
    <ActionKeyTooltip action={entry.action}>{button}</ActionKeyTooltip>
  ) : (
    button
  );
}
