import { useEffect, useState } from "react";
import { Bell, CheckCircle2, Info } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { Button } from "../Button";
import { NewMark } from "../NewMark";
import { EmptyState } from "../EmptyState";
import { Modal, ModalClose } from "../Modal";
import { ICON_SIZE } from "../iconSize";
import { clock } from "@/utils/clock";
import { formatClockTime, formatRelativeAgo } from "@/utils/formatters";
import { toast, type ToastAction } from "./toast";
import { toastDescription } from "./toastDescription";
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
 * Whether `action` of `entry` can still be pressed (#9109). A lasting next step
 * (Retry, Restart to update, Show…) stands until it is pressed: the copy rule
 * only offers it when running it again is safe. An offer bound to its moment
 * (`expires`: Undo, Reopen) stands only while its toast is still on offer.
 */
function stands(entry: ToastHistoryEntry, action: ToastAction | undefined): boolean {
  if (!action) return false;
  return !action.expires || toast.isActive(entry.id);
}

/** How often the rows' relative times ("2 min ago") refresh while the panel is open (#9232). */
export const HISTORY_TICK_MS = 30_000;

/**
 * Whether `entry` still offers a button that can be pressed (#9232): Clear
 * keeps such rows, since a standing Retry or Restart is the useful part.
 */
function hasStandingAction(entry: ToastHistoryEntry): boolean {
  return stands(entry, entry.action) || stands(entry, entry.cancel);
}

/**
 * The rows in panel order (#9232): the ones nobody had seen when the panel
 * opened first, newest first within each group.
 */
function panelOrder(entries: readonly ToastHistoryEntry[]): ToastHistoryEntry[] {
  return [...entries.filter((e) => e.fresh), ...entries.filter((e) => !e.fresh)];
}

/** The current time, refreshed every {@link HISTORY_TICK_MS} while `active`. */
function useTickingNow(active: boolean): number {
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(clock.now());
    const handle = clock.setInterval(() => setNow(clock.now()), HISTORY_TICK_MS);
    return () => clock.clearInterval(handle);
  }, [active]);
  return active ? now : clock.now();
}

/** Press a button of `entry` from the history: run it, take its toast down, close. */
function pressAction(entry: ToastHistoryEntry, slot: "action" | "cancel"): void {
  runHistoryAction(entry.key, slot);
  toast.dismiss(entry.id);
  closeNotificationHistory();
}

/** `entry`'s link, closing the panel as it leads away; the toast stays up. */
function historyLink(entry: ToastHistoryEntry): ToastAction | undefined {
  const { link } = entry;
  if (!link) return undefined;
  return {
    label: link.label,
    testId: "notification-history-link",
    onClick: () => {
      closeNotificationHistory();
      link.onClick();
    },
  };
}

/**
 * The row's buttons, in the toast's order and look (#9110): the decline as a
 * ghost button before the action, which is then the primary one. An expired
 * offer reads "Undo no longer available" in place of its button (#9109).
 */
function RowActions({ entry }: { entry: ToastHistoryEntry }) {
  const { action, cancel } = entry;
  const expired = [action, cancel].find((a) => a?.expires && !stands(entry, a));
  const live = (["cancel", "action"] as const).filter((slot) => stands(entry, entry[slot]));
  if (live.length === 0 && !expired) return null;
  return (
    <div className="th-notification-history__actions">
      {expired && live.length === 0 && (
        <span
          className="th-notification-history__expired"
          data-testid="notification-history-expired"
        >
          {`${expired.label} no longer available`}
        </span>
      )}
      {live.map((slot) => {
        const button = entry[slot] as ToastAction;
        const variant = slot === "cancel" ? "ghost" : cancel ? "primary" : "secondary";
        return (
          <Button
            key={slot}
            size="sm"
            variant={variant}
            data-testid={
              slot === "cancel" ? "notification-history-cancel" : "notification-history-action"
            }
            aria-label={`${button.label}: ${entry.message}`}
            onClick={() => pressAction(entry, slot)}
          >
            {button.label}
          </Button>
        );
      })}
    </div>
  );
}

/** One notification in the list. */
function NotificationRow({ entry, now }: { entry: ToastHistoryEntry; now: number }) {
  const { label, Icon: kindIcon } = KIND[entry.kind];
  // A toast that drew a meaning glyph (#8561) draws the same one here.
  const Icon = entry.glyph ? TOAST_GLYPHS[entry.glyph] : kindIcon;
  // The toast's own description, Details and link (#9109).
  const description = toastDescription(
    entry.description,
    entry.details,
    "notification-history",
    historyLink(entry)
  );
  return (
    <li
      className={`th-notification-history__row th-notification-history__row--${entry.kind}`}
      data-testid="notification-history-entry"
      data-kind={entry.kind}
      data-glyph={entry.glyph}
      data-fresh={entry.fresh ? "true" : undefined}
    >
      <Icon className="th-notification-history__icon" size={ICON_SIZE.sm} aria-hidden />
      <div className="th-notification-history__text">
        <span className="th-notification-history__title">
          <span className="sr-only">{`${entry.fresh ? "New, " : ""}${label}: `}</span>
          {entry.fresh && (
            <NewMark
              className="th-notification-history__new"
              announced={false}
              data-testid="notification-history-new"
            />
          )}
          {entry.message}
        </span>
        {description && <div className="th-notification-history__description">{description}</div>}
      </div>
      <span className="th-notification-history__when">
        {entry.count > 1 && (
          <span
            className="th-notification-history__count"
            data-testid="notification-history-count"
            aria-label={`${entry.count} times`}
          >
            {`×${entry.count}`}
          </span>
        )}
        <time
          className="th-notification-history__time"
          dateTime={new Date(entry.at).toISOString()}
          title={formatClockTime(entry.at)}
        >
          {formatRelativeAgo(now - entry.at, { seconds: true })}
        </time>
      </span>
      <RowActions entry={entry} />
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
  const now = useTickingNow(open);
  const clearable = entries.some((e) => !hasStandingAction(e));
  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? openNotificationHistory() : closeNotificationHistory())}
      title="Recent notifications"
      description={`The last ${MAX_HISTORY} notifications of this session, newest first. They are not kept after termiHub restarts. Clear keeps the ones whose button still stands.`}
      data-testid="notification-history"
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => clearToastHistory(hasStandingAction)}
            disabled={!clearable}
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
          {panelOrder(entries).map((entry) => (
            <NotificationRow key={entry.key} entry={entry} now={now} />
          ))}
        </ul>
      )}
    </Modal>
  );
}
