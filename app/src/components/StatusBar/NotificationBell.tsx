import { Bell, BellDot } from "lucide-react";
import { openNotificationHistory, useToastHistory } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";

/**
 * The status bar's bell (#6904): opens "Recent notifications", this session's
 * last toasts. While notifications arrived with the window in the background
 * and have not been seen, it shows how many; its accessible name says so too
 * ("Recent notifications, 2 missed"), so a screen reader hears the count.
 */
export function NotificationBell() {
  const { missed } = useToastHistory();
  const label =
    missed > 0
      ? `Recent notifications, ${missed} missed — click to open`
      : "Recent notifications — click to open";
  const Icon = missed > 0 ? BellDot : Bell;
  return (
    <button
      type="button"
      className={`status-bar__item status-bar__item--interactive status-bar__item--with-icon${
        missed > 0 ? " status-bar__item--warning" : ""
      }`}
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      data-testid="notification-bell"
      data-missed={missed > 0 ? String(missed) : undefined}
      onClick={openNotificationHistory}
    >
      <Icon size={ICON_SIZE.xs} aria-hidden />
      {missed > 0 && <span data-testid="notification-bell-count">{missed}</span>}
      {/* In the "+N" popover the item says what it is (#6390). */}
      <span className="status-bar__panel-text">Notifications</span>
    </button>
  );
}
