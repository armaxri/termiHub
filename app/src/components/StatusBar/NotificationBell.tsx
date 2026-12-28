import { Bell, BellDot } from "lucide-react";
import { openNotificationHistory, useToastHistory } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { actionLabel, actionTitle } from "@/services/actionLabel";
import { StatusBarTip } from "./StatusBarTip";

/**
 * The status bar's bell (#6904): opens "Recent notifications", this session's
 * last toasts. While notifications arrived with the window in the background
 * and have not been seen, it shows how many; its accessible name says so too
 * ("Recent notifications, 2 missed"), so a screen reader hears the count.
 * A failure or warning the toast stack holds out of view, never seen, counts
 * too, also with the window in front (#8553). With a failure among them the
 * bell takes the failure tone, otherwise the warning tone. With the status bar
 * hidden, a missed count still shows: the fallback pill at the top right draws this
 * same bell (`HiddenStatusBarPill`, #9500).
 */
export function NotificationBell() {
  const { missed, missedFailures } = useToastHistory();
  const tone = missedFailures > 0 ? " status-bar__item--failure" : " status-bar__item--warning";
  const missedText = missed > 0 ? `, ${missed} missed` : "";
  const label = `${actionLabel("recent-notifications")}${missedText} — click to open`;
  // The tooltip adds the key bound to Recent notifications (#9777).
  const tip = `${actionTitle("recent-notifications")}${missedText} — click to open`;
  const Icon = missed > 0 ? BellDot : Bell;
  return (
    <StatusBarTip content={tip}>
      <button
        type="button"
        className={`status-bar__item status-bar__item--interactive status-bar__item--with-icon${
          missed > 0 ? tone : ""
        }`}
        aria-label={label}
        aria-haspopup="dialog"
        data-testid="notification-bell"
        data-missed={missed > 0 ? String(missed) : undefined}
        data-missed-failures={missedFailures > 0 ? String(missedFailures) : undefined}
        onClick={openNotificationHistory}
      >
        <Icon size={ICON_SIZE.xs} aria-hidden />
        {missed > 0 && <span data-testid="notification-bell-count">{missed}</span>}
        {/* In the "+N" popover the item says what it is (#6390). */}
        <span className="status-bar__panel-text">Notifications</span>
      </button>
    </StatusBarTip>
  );
}
