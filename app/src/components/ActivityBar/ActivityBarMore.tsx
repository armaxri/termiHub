import { MoreHorizontal, type LucideIcon } from "lucide-react";
import {
  AttentionMark,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  Tooltip,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { AttentionTone } from "@/utils/attention";
import { moreViewsLabel } from "./activityBarOverflow";

/** An item behind "More views": a view or the Log viewer. */
export interface MoreViewEntry {
  key: string;
  icon: LucideIcon;
  label: string;
  /** The key bound to the item's command (#9777), or `null` while none is. */
  shortcut?: string | null;
  /** The item's test id in the bar, kept on its menu row (#8762). */
  testId: string;
  /** A count that needs attention, as the bar item shows it. */
  badge?: number;
  badgeLabel?: string;
  badgeTone?: AttentionTone;
  onSelect(): void;
}

/** Props for {@link ActivityBarMore}. */
export interface ActivityBarMoreProps {
  entries: MoreViewEntry[];
  horizontal?: boolean;
  /** The bar is one Tab stop (#8594). */
  tabIndex: number;
}

/** The most urgent tone behind "More views", or `null` when none waits. */
function worstTone(entries: MoreViewEntry[]): AttentionTone | null {
  const waiting = entries.filter((entry) => (entry.badge ?? 0) > 0);
  if (waiting.some((entry) => (entry.badgeTone ?? "error") === "error")) return "error";
  return waiting.length > 0 ? "notice" : null;
}

/**
 * The "More views" item above the gear (#8762): the activity-bar items the
 * bar has no room for, in a menu, like the status bar's "N more" (#6390). A
 * count behind it puts the bar's attention mark on it (#9495), as the gear carries its own.
 */
export function ActivityBarMore({ entries, horizontal, tabIndex }: ActivityBarMoreProps) {
  if (entries.length === 0) return null;
  const tone = worstTone(entries);
  const waiting = entries.filter((entry) => (entry.badge ?? 0) > 0).length;
  const needs = waiting > 0 ? ` (${waiting} need${waiting === 1 ? "s" : ""} attention)` : "";
  const label = `${moreViewsLabel(entries.map((entry) => entry.label))}${needs}`;
  return (
    <DropdownMenuRoot>
      <Tooltip content={label} side={horizontal ? "bottom" : "right"}>
        <DropdownMenuTrigger asChild>
          <button
            className="activity-bar__item"
            aria-label={label}
            data-testid="activity-bar-more"
            data-icon="ellipsis"
            data-hidden-count={entries.length}
            tabIndex={tabIndex}
          >
            <MoreHorizontal size={ICON_SIZE.xl} strokeWidth={1.5} />
            {tone && (
              <AttentionMark
                tone={tone}
                className="activity-bar__dot"
                testId="activity-bar-more-dot"
              />
            )}
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent
        side={horizontal ? "bottom" : "right"}
        align="end"
        sideOffset={4}
        data-testid="activity-bar-more-menu"
      >
        {entries.map((entry) => {
          const counted = (entry.badge ?? 0) > 0;
          const Icon = entry.icon;
          return (
            <MenuItem
              key={entry.key}
              onSelect={entry.onSelect}
              data-testid={entry.testId}
              icon={<Icon size={ICON_SIZE.sm} />}
              hint={counted ? entry.badgeLabel : undefined}
              shortcut={entry.shortcut}
            >
              {entry.label}
            </MenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
