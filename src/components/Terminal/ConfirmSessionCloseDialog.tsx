import { useState } from "react";
import { closeTabsNow } from "@/utils/closeTabs";
import { getLayoutRenderTree } from "@/store/layoutSelectors";
import { getAllLeaves } from "@/utils/panelTree";
import { ConfirmDialog } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { showReopenToast } from "@/utils/reopenTab";
import { closeConfirmWithout, resolveCloseConfirm } from "@/utils/closeConfirm";
import type { SessionCloseConfirmRequest } from "@/types/terminal";

/**
 * Confirmation dialog shown before tearing down a live session by closing a tab
 * (via the tab X, middle-click, context menu or the close-tab shortcut — see
 * `tabCloseFlow.ts`), a split panel, or a whole tab group, while the
 * `settings.closeLiveSessionConfirm` choice asks for that kind of close
 * (#5844). A panel or group close also
 * prompts when it would discard unsaved editors (UX2-001, UX2-003); the "Don't
 * ask again" opt-out is then hidden, since it only covers live sessions.
 *
 * Reads `pendingSessionCloseConfirm` from the store; renders nothing when no
 * request is pending. Confirming performs the close (and, for a tab with a known
 * connection, fires an Undo/Reopen toast). The dialog's "Don't ask again"
 * checkbox is local state that only takes effect on confirm: confirming with it
 * ticked stops asking for closes like this one (the shortcut or the pointer),
 * keeping the confirm for the other kind, while cancelling discards the tick
 * and leaves the setting untouched.
 * This honours the checkbox contract from {@link ConfirmDialog} (a checkbox
 * applies on confirm, not the moment it is ticked).
 */
export function ConfirmSessionCloseDialog() {
  const request = useAppStore((s) => s.pendingSessionCloseConfirm);
  const setRequest = useAppStore((s) => s.setPendingSessionCloseConfirm);
  const closeTab = useAppStore((s) => s.closeTab);
  const removePanel = useAppStore((s) => s.removePanel);
  const closeTabGroup = useAppStore((s) => s.closeTabGroup);
  const settings = useProjectedSettings();
  const updateSettings = useAppStore((s) => s.updateSettings);
  // Local, deferred checkbox state — committed only on confirm, discarded on cancel.
  const [dontAsk, setDontAsk] = useState(false);

  if (!request) return null;

  const handleCancel = () => {
    setDontAsk(false);
    setRequest(null);
  };

  const handleConfirm = () => {
    if (dontAsk) {
      // Stop asking for the trigger that raised this prompt only (#5189,
      // #5844): Cmd/Ctrl+W keeps the pointer confirm and vice versa.
      const trigger =
        request.kind === "panel" || request.kind === "tabs"
          ? "pointer"
          : (request.trigger ?? "pointer");
      const closeLiveSessionConfirm = closeConfirmWithout(resolveCloseConfirm(settings), trigger);
      void updateSettings({ ...settings, closeLiveSessionConfirm });
    }
    if (request.kind === "tab") {
      closeTab(request.tabId, request.panelId);
      showReopenToast(request.reopen);
    } else if (request.kind === "panel") {
      removePanel(request.panelId);
    } else if (request.kind === "tabs") {
      const ids = new Set(request.tabIds);
      const panel = getAllLeaves(getLayoutRenderTree()).find((l) => l.id === request.panelId);
      closeTabsNow(request.panelId, panel?.tabs.filter((t) => ids.has(t.id)) ?? []);
    } else {
      closeTabGroup(request.tabGroupId);
    }
    setDontAsk(false);
    setRequest(null);
  };

  const { title, message, confirmLabel } = dialogCopy(request);
  // The opt-out only suppresses live-session prompts, so it is not offered when
  // the close would also discard unsaved editors.
  const offerDontAsk = request.kind === "tab" || request.dirtyCount === 0;

  return (
    <ConfirmDialog
      open
      title={title}
      message={message}
      confirmLabel={confirmLabel}
      onConfirm={handleConfirm}
      onCancel={handleCancel}
      dontAskAgain={
        offerDontAsk
          ? { checked: dontAsk, onChange: setDontAsk, label: "Don't ask again" }
          : undefined
      }
      data-testid="confirm-session-close-dialog"
    />
  );
}

/** Title, body and confirm label for each request kind. */
function dialogCopy(request: SessionCloseConfirmRequest): {
  title: string;
  message: string;
  confirmLabel: string;
} {
  switch (request.kind) {
    case "tab":
      return {
        title: "Close tab?",
        message: tabMessage(request.label, request.running),
        confirmLabel: "Close tab",
      };
    case "panel":
      return {
        title: "Close panel?",
        message: panelMessage(
          request.tabCount,
          request.liveCount,
          request.dirtyCount,
          request.runningCount
        ),
        confirmLabel: "Close panel",
      };
    case "group":
      return {
        title: "Close group?",
        message: groupMessage(
          request.label,
          request.liveCount,
          request.dirtyCount,
          request.runningCount
        ),
        confirmLabel: "Close group",
      };
    case "tabs":
      return {
        title: `Close ${request.tabCount} tabs?`,
        message: `Closing them will ${lossPhrase(request.liveCount, request.dirtyCount, request.runningCount)}.`,
        confirmLabel: "Close tabs",
      };
  }
}

/**
 * A single tab's body (#6751): names the running program when the shell
 * reported one, else says a program runs, else the plain live-session copy.
 */
function tabMessage(label: string, running?: { program: string | null }): string {
  if (!running) return `Closing “${label}” will end its live session.`;
  const what = running.program ? `“${running.program}”` : "A program";
  return `${what} is still running in “${label}”. Closing the tab ends it.`;
}

/**
 * "stop N running programs, end M other live sessions and discard K unsaved
 * editors", omitting a zero count. Running programs are counted apart from the
 * idle sessions (#6751), so a close that stops a build reads differently from
 * one that only ends idle prompts.
 */
function lossPhrase(liveCount: number, dirtyCount: number, runningCount = 0): string {
  const parts: string[] = [];
  const running = Math.min(runningCount, liveCount);
  const otherLive = liveCount - running;
  if (running > 0) {
    parts.push(`stop ${running} running program${running === 1 ? "" : "s"}`);
  }
  if (otherLive > 0) {
    const other = running > 0 ? "other " : "";
    parts.push(`end ${otherLive} ${other}live session${otherLive === 1 ? "" : "s"}`);
  }
  if (dirtyCount > 0) {
    parts.push(`discard ${dirtyCount} unsaved editor${dirtyCount === 1 ? "" : "s"}`);
  }
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Count-aware body for a group close: programs stopped, live sessions ending and unsaved editors lost. */
function groupMessage(
  label: string,
  liveCount: number,
  dirtyCount: number,
  runningCount?: number
): string {
  return `Closing group “${label}” will ${lossPhrase(liveCount, dirtyCount, runningCount)}.`;
}

/** Count-aware body for a panel close: N tabs total, the programs, sessions and editors lost. */
function panelMessage(
  tabCount: number,
  liveCount: number,
  dirtyCount: number,
  runningCount?: number
): string {
  const tabs = `${tabCount} tab${tabCount === 1 ? "" : "s"}`;
  return `Closing this panel will close ${tabs}, ${lossPhrase(liveCount, dirtyCount, runningCount)}.`;
}
