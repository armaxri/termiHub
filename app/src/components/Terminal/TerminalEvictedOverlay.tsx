import { useCallback, useEffect, useState } from "react";
import { MonitorX, RefreshCw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import { useProjectedSessionLifecycle } from "@/store/useSessionLifecycle";
import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { findLeafByTab } from "@/utils/panelTree";
import { requestTabClose } from "@/utils/tabCloseFlow";
import { TerminalPaneNotice } from "./TerminalPaneNotice";
import { withReclaimHint } from "./takenOverCopy";

interface TerminalEvictedOverlayProps {
  tabId: string;
  /**
   * Called right before the Reclaim attach is sent. The caller clears this tab's
   * stale screen so the daemon's buffer replay repaints it cleanly instead of
   * appending a duplicate of the scrollback.
   */
  onBeforeReclaim?: () => void;
  /**
   * Whether this tab is the active (visible) one. Moves focus to **Reclaim**
   * when the notice appears (#4514); background tabs never steal focus.
   */
  isActive?: boolean;
}

/**
 * "Taken over by another termiHub" notice (maintainer decision:
 * single-attach). Only one termiHub or window controls a session at a time; when
 * another one attaches, this tab rests in the sticky `evicted` state — the session
 * is alive elsewhere, input is not sent, and nothing reconnects on its own (that
 * would ping-pong control). The only way back is the explicit **Reclaim** action,
 * which takes control (evicting the other side in turn).
 */
export function TerminalEvictedOverlay({
  tabId,
  onBeforeReclaim,
  isActive = false,
}: TerminalEvictedOverlayProps) {
  const reclaimSession = useAppStore((s) => s.reclaimSession);
  const lifecycle = useProjectedSessionLifecycle(tabId);
  const handleReclaim = useCallback(async () => {
    onBeforeReclaim?.();
    await reclaimSession(tabId);
  }, [tabId, reclaimSession, onBeforeReclaim]);

  if (!lifecycle.evicted) return null;

  return (
    <EvictedNotice
      tabId={tabId}
      evictedBy="desktop"
      heading={t("terminal.evicted.heading")}
      subheading={withReclaimHint(t("terminal.evicted.detail"))}
      onReclaim={handleReclaim}
      isActive={isActive}
    />
  );
}

interface TerminalWindowEvictedOverlayProps {
  /** The tab showing the session (its Close tab action closes it). */
  tabId: string;
  /** The tab's session, taken over by another window of this app. */
  sessionId: string;
  /** The window that now controls the session (name shown in the copy). */
  controllingWindowName: string;
  /** Called right before the claim is sent (see {@link TerminalEvictedOverlayProps}). */
  onBeforeReclaim?: () => void;
  /** Whether this tab is the active one (see {@link TerminalEvictedOverlayProps}). */
  isActive?: boolean;
}

/**
 * "Taken over by another window" notice (#3368) — the same-machine,
 * multi-window counterpart of {@link TerminalEvictedOverlay}. Only one window
 * controls a session; when another window takes it over, this window keeps
 * rendering the tab but its input and resize are dropped (in the backend too)
 * until the user explicitly presses **Reclaim**, which claims the session for
 * this window and evicts the other one in turn. Nothing reclaims automatically.
 * The remote desktop tab shows it too.
 */
export function TerminalWindowEvictedOverlay({
  tabId,
  sessionId,
  controllingWindowName,
  onBeforeReclaim,
  isActive = false,
}: TerminalWindowEvictedOverlayProps) {
  const reclaimWindowSession = useAppStore((s) => s.reclaimWindowSession);
  const handleReclaim = useCallback(async () => {
    onBeforeReclaim?.();
    await reclaimWindowSession(sessionId);
  }, [sessionId, reclaimWindowSession, onBeforeReclaim]);

  return (
    <EvictedNotice
      tabId={tabId}
      evictedBy="window"
      heading={t("terminal.windowEvicted.heading")}
      subheading={withReclaimHint(
        tf("terminal.windowEvicted.detail", { window: controllingWindowName })
      )}
      onReclaim={handleReclaim}
      isActive={isActive}
    />
  );
}

/**
 * Both take-over variants as the one session strip (#8040, #8644): a pane
 * notice above the kept scrollback, which stays readable and selectable (the
 * session still runs elsewhere, so its text is the most useful thing on
 * screen). **Reclaim** is the primary action, **Close tab** the secondary,
 * and the "x" dismisses it like every other session notice. Input stays
 * blocked while the session is taken over, whether the strip shows or not.
 *
 * A dismissed strip comes back when the tab is shown again, so Reclaim is
 * never out of reach for good.
 */
function EvictedNotice({
  tabId,
  evictedBy,
  heading,
  subheading,
  onReclaim,
  isActive,
}: {
  tabId: string;
  evictedBy: "desktop" | "window";
  heading: string;
  subheading: string;
  onReclaim: () => Promise<void>;
  isActive: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!isActive) setDismissed(false);
  }, [isActive]);

  const handleDismiss = useCallback(() => setDismissed(true), []);

  // The one close decision every tab close takes (#9027): the strip's Close
  // tab asks exactly when the tab X does (a run in the tab, a background
  // session's notice), and a taken-over session ends nothing, so it asks
  // nothing about it. A terminal holds no unsaved edits, so the generic
  // unsaved-changes prompt never applies here.
  const handleClose = useCallback(() => {
    const leaf = findLeafByTab(getComposedLayout(useAppStore.getState()).rootPanel, tabId);
    const tab = leaf?.tabs.find((t) => t.id === tabId);
    if (leaf && tab) requestTabClose(tab, leaf.id, "pointer");
  }, [tabId]);

  if (dismissed) return null;

  // An async Reclaim handler opts the Button into its pending lifecycle
  // (disabled + spinner while the reclaim is in flight), so a double click can
  // never fire two reclaims. The store actions already toast a failure.
  return (
    <TerminalPaneNotice
      variant="evicted"
      cause={evictedBy}
      // A state change, not a failure: the session is alive elsewhere (#4514).
      tone="neutral"
      data-testid="terminal-evicted-overlay"
      onDismiss={handleDismiss}
      dismissLabel={t("terminal.notice.dismiss")}
      dismissTestId="terminal-evicted-dismiss-btn"
      icon={<MonitorX size={PANE_NOTICE_ICON_SIZE} data-testid="terminal-evicted-icon" />}
      heading={heading}
      subheading={subheading}
      announce="polite"
      autoFocusPrimaryAction={isActive}
      actions={
        <>
          <Button
            variant="primary"
            size="sm"
            icon={<RefreshCw size={ICON_SIZE.sm} />}
            onClick={onReclaim}
            data-testid="terminal-evicted-reclaim-btn"
          >
            {t("terminal.evicted.reclaim")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleClose}
            data-testid="terminal-evicted-close-btn"
          >
            {t("terminal.evicted.closeTab")}
          </Button>
        </>
      }
    />
  );
}
