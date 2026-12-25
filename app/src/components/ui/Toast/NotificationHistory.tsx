import { Bell, CheckCircle2, Info } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button } from "../Button";
import { EmptyState } from "../EmptyState";
import { Modal, ModalClose } from "../Modal";
import { ICON_SIZE } from "../iconSize";
import { clock } from "@/utils/clock";
import { formatClockTime, formatRelativeAgo } from "@/utils/formatters";
import { toast } from "./toast";
import { TOAST_GLYPHS } from "./toastGlyphs";
import {
  clearToastHistory,
  closeNotificationHistory,
  MAX_HISTORY,
  openNotificationHistory,
  runHistoryAction,
  useToastHistory,
  type ToastHistoryEntry,
  type ToastHistoryKind,
} from "./toastHistory";
import "./notificationHistory.css";

/** What a screen reader says before each notification, and its icon. */
const KIND: Record<ToastHistoryKind, { label: string; Icon: typeof Info }> = {
  error: { label: "Error", Icon: MEANING_ICONS.failure },
  warning: { label: "Warning", Icon: MEANING_ICONS.warning },
  success: { label: "Done", Icon: CheckCircle2 },
  info: { label: "Info", Icon: Info },
};

/**
 * Whether the button of `entry` can still be pressed. An error's or a
 * warning's recovery (Retry, Show…) can always run again — the copy rule only offers it when that
 * is safe. An undo offer stands only while its toast is still on offer.
 */
function actionStands(entry: ToastHistoryEntry): boolean {
  if (!entry.action) return false;
  return entry.kind === "error" || entry.kind === "warning" || toast.isActive(entry.id);
}

/** Press `entry`'s button from the history: run it, take its toast down, close. */
function pressAction(entry: ToastHistoryEntry): void {
  runHistoryAction(entry.key);
  toast.dismiss(entry.id);
  closeNotificationHistory();
}

/** One notification in the list. */
function NotificationRow({ entry, now }: { entry: ToastHistoryEntry; now: number }) {
  const { label, Icon: kindIcon } = KIND[entry.kind];
  // A toast that drew a meaning glyph (#8561) draws the same one here.
  const Icon = entry.glyph ? TOAST_GLYPHS[entry.glyph] : kindIcon;
  const stands = actionStands(entry);
  return (
    <li
      className={`th-notification-history__row th-notification-history__row--${entry.kind}`}
      data-testid="notification-history-entry"
      data-kind={entry.kind}
      data-glyph={entry.glyph}
    >
      <Icon className="th-notification-history__icon" size={ICON_SIZE.sm} aria-hidden />
      <div className="th-notification-history__text">
        <span className="th-notification-history__title">
          <span className="sr-only">{`${label}: `}</span>
          {entry.message}
        </span>
        {entry.description && (
          <span className="th-notification-history__description">{entry.description}</span>
        )}
      </div>
      <time
        className="th-notification-history__time"
        dateTime={new Date(entry.at).toISOString()}
        title={formatClockTime(entry.at)}
      >
        {formatRelativeAgo(now - entry.at, { seconds: true })}
      </time>
      {stands && entry.action && (
        <Button
          size="sm"
          variant="secondary"
          className="th-notification-history__action"
          data-testid="notification-history-action"
          aria-label={`${entry.action.label}: ${entry.message}`}
          onClick={() => pressAction(entry)}
        >
          {entry.action.label}
        </Button>
      )}
    </li>
  );
}

/**
 * The "Recent notifications" panel (#6904): this session's last toasts, newest
 * first, with when each came and the buttons still on offer. Opened from the
 * status bar's bell or the command palette ("Recent notifications"). Mounted
 * once, in `App` beside the toast hub.
 */
export function NotificationHistory() {
  const { entries, open } = useToastHistory();
  const now = clock.now();
  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? openNotificationHistory() : closeNotificationHistory())}
      title="Recent notifications"
      description={`The last ${MAX_HISTORY} notifications of this session, newest first. They are not kept after termiHub restarts.`}
      data-testid="notification-history"
      footer={
        <>
          <Button
            variant="ghost"
            onClick={clearToastHistory}
            disabled={entries.length === 0}
            data-testid="notification-history-clear"
          >
            Clear
          </Button>
          <ModalClose>
            <Button variant="secondary">Close</Button>
          </ModalClose>
        </>
      }
    >
      {entries.length === 0 ? (
        <EmptyState
          icon={<Bell size={ICON_SIZE.md} aria-hidden />}
          title="No notifications yet"
          description="Failures, background events and undo offers show here for the rest of this session."
        />
      ) : (
        <ul className="th-notification-history__list" aria-label="Notifications, newest first">
          {entries.map((entry) => (
            <NotificationRow key={entry.key} entry={entry} now={now} />
          ))}
        </ul>
      )}
    </Modal>
  );
}
