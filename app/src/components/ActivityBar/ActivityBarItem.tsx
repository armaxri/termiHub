import { LucideIcon } from "lucide-react";
import { AttentionMark, Tooltip } from "@/components/ui";
import type { AttentionTone } from "@/utils/attention";
import { withActionAccelerator } from "@/services/keybindings";

import { ICON_SIZE } from "@/components/ui/iconSize";
interface ActivityBarItemProps {
  icon: LucideIcon;
  /** The glyph's lucide name, rendered as `data-icon` (#5848). */
  iconName?: string;
  label: string;
  /** The sidebar view this item opens, rendered as `data-view` (focus return, #6593). */
  view?: string;
  /**
   * The bindable command this item runs (#9777): its tooltip shows the key
   * bound to it after the item's name. The accessible name stays the name.
   */
  action?: string;
  isActive: boolean;
  onClick: () => void;
  /** A count that needs attention, shown on the icon (e.g. monitors down, #6829). */
  badge?: number;
  /** What the badge counts, said with the label ("1 monitor down"). */
  badgeLabel?: string;
  /**
   * The badge's attention tone (#6901): `error` (red) for what failed, such as
   * monitors down; `notice` (amber) for what is offered, such as updates. The
   * badge draws the bar's `AttentionMark` before its count, so the two tones
   * differ by shape as well as colour (#9495).
   */
  badgeTone?: AttentionTone;
  /**
   * The bar is one Tab stop (#8594): `0` for the item that holds it, `-1` for
   * the rest, which the arrow keys reach.
   */
  tabIndex?: number;
}

export function ActivityBarItem({
  icon: Icon,
  iconName,
  label,
  view,
  action,
  isActive,
  onClick,
  badge,
  badgeLabel,
  badgeTone = "error",
  tabIndex,
}: ActivityBarItemProps) {
  const counted = badge !== undefined && badge > 0;
  const name = counted && badgeLabel ? `${label}, ${badgeLabel}` : label;
  return (
    <Tooltip content={action ? withActionAccelerator(name, action) : name}>
      <button
        className={`activity-bar__item ${isActive ? "activity-bar__item--active" : ""}`}
        onClick={(e) => {
          // WebKit does not focus a button on a pointer click, so the item
          // focused before kept its ring beside the new active one (#7473).
          e.currentTarget.focus({ preventScroll: true });
          onClick();
        }}
        aria-label={name}
        aria-current={isActive ? "page" : undefined}
        tabIndex={tabIndex}
        data-testid={`activity-bar-${label.toLowerCase().replace(/\s+/g, "-")}`}
        data-icon={iconName}
        data-view={view}
      >
        <Icon size={ICON_SIZE.xl} strokeWidth={1.5} />
        {counted && (
          <span
            className={`activity-bar__badge activity-bar__badge--${badgeTone}`}
            aria-hidden="true"
            data-tone={badgeTone}
            data-testid={`activity-bar-badge-${view ?? label}`}
          >
            <AttentionMark tone={badgeTone} onFill className="activity-bar__badge-mark" />
            {badge > 99 ? "99+" : badge}
          </span>
        )}
        {isActive && <div className="activity-bar__indicator" aria-hidden="true" />}
      </button>
    </Tooltip>
  );
}
