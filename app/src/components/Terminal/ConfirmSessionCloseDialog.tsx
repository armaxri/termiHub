import { useState } from "react";
import { closeTabsNow } from "@/utils/closeTabs";
import { getLayoutRenderTree } from "@/store/layoutSelectors";
import { getAllLeaves } from "@/utils/panelTree";
import { ConfirmDialog } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { showReopenToast } from "@/utils/reopenTab";
import { closeConfirmWithout, resolveCloseConfirm } from "@/utils/closeConfirm";
import { mergePanel, mergeTabGroups } from "@/utils/panelMove";
import { closeTabGroupsNow } from "@/utils/tabGroupCloseGuard";
import type { SessionCloseConfirmRequest } from "@/types/terminal";
import { joinWords, joinWordsCapped, quoteName } from "@/utils/joinWords";

/**
 * Confirmation dialog shown before tearing down a live session by closing a tab
 * (via the tab X, middle-click, context menu or the close-tab shortcut — see
 * `tabCloseFlow.ts`), a split panel, a whole tab group or every group but one,
 * while the
 * `settings.closeLiveSessionConfirm` choice asks for that kind of close
 * (#5844). A panel or group close also
 * prompts when it would discard unsaved editors; the "Don't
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
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  // Local, deferred checkbox state — committed only on confirm, discarded on cancel.
  const [dontAsk, setDontAsk] = useState(false);

  if (!request) return null;

  const handleCancel = () => {
    setDontAsk(false);
    setRequest(null);
  };

  // A panel with a neighbour leads with "Merge into …" (#6750), and a group
  // close with "Move tabs to …" (#8363): either keeps every session, so the
  // destructive close becomes the secondary choice.
  const mergeLabelText = primaryMergeLabel(request);

  const handleMerge = () => {
    if (request.kind === "panel") mergePanel(request.panelId);
    else if (request.kind === "group" && request.mergeInto) {
      mergeTabGroups([request.tabGroupId], request.mergeInto.tabGroupId);
    } else if (request.kind === "groups") {
      mergeTabGroups(request.tabGroupIds, request.keep.tabGroupId);
    }
    setDontAsk(false);
    setRequest(null);
  };

  const handleConfirm = () => {
    if (dontAsk) {
      // Stop asking for the trigger that raised this prompt only (#5189,
      // #5844): Cmd/Ctrl+W keeps the pointer confirm and vice versa.
      const trigger =
        request.kind === "group" || request.kind === "tab"
          ? (request.trigger ?? "pointer")
          : "pointer";
      void updateSettingsWith((s) => ({
        ...s,
        closeLiveSessionConfirm: closeConfirmWithout(resolveCloseConfirm(s), trigger),
      }));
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
    } else if (request.kind === "groups") {
      closeTabGroupsNow(request.tabGroupIds, request.keep.tabGroupId);
    } else {
      closeTabGroup(request.tabGroupId);
    }
    setDontAsk(false);
    setRequest(null);
  };

  const { title, message, confirmLabel } = dialogCopy(request);
  // The opt-out only suppresses live-session prompts, so it is not offered when
  // the close would also discard unsaved editors, nor beside a merge, whose
  // dialog is a choice between keeping and ending the sessions.
  const offerDontAsk = !mergeLabelText && (request.kind === "tab" || request.dirtyCount === 0);

  return (
    <ConfirmDialog
      open
      title={title}
      message={message}
      confirmLabel={mergeLabelText ?? confirmLabel}
      confirmVariant={mergeLabelText ? "primary" : undefined}
      // Merge, the red close and Cancel do not fit one row of the default
      // width; the wide dialog keeps them on one line (#6750).
      size={mergeLabelText ? "lg" : undefined}
      onConfirm={mergeLabelText ? handleMerge : handleConfirm}
      alternateAction={
        mergeLabelText && request.kind !== "tab"
          ? {
              label: closeAndEndLabel(request.liveCount, request.dirtyCount, confirmLabel),
              variant: "danger",
              onClick: handleConfirm,
            }
          : undefined
      }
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
          request.runningCount,
          request.mergeInto?.place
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
          request.runningCount,
          request.mergeInto?.name
        ),
        confirmLabel: "Close group",
      };
    case "groups": {
      const n = request.tabGroupIds.length;
      return {
        title: `Close ${n} other group${n === 1 ? "" : "s"}?`,
        message: closeMessage(
          groupsSubject(request.names),
          lossParts(request.liveCount, request.dirtyCount, request.runningCount),
          moveKeeps(request.keep.name)
        ),
        confirmLabel: n === 1 ? "Close group" : "Close groups",
      };
    }
    case "tabs":
      return {
        title: `Close ${request.tabCount} tabs?`,
        message: closeMessage(
          "them",
          lossParts(request.liveCount, request.dirtyCount, request.runningCount)
        ),
        confirmLabel: "Close tabs",
      };
  }
}

/**
 * A single tab's body (#6751): names the running program when the shell
 * reported one, else says a program runs, else the plain live-session copy.
 */
function tabMessage(label: string, running?: { program: string | null }): string {
  if (!running) return `Closing ${quoteName(label)} will end its live session.`;
  const what = running.program ? quoteName(running.program) : "A program";
  return `${what} is still running in ${quoteName(label)}. Closing the tab ends it.`;
}

/**
 * The losses of a close, for {@link closeMessage}: "stop N running programs",
 * "end M other live sessions", "discard K unsaved editors", omitting a zero
 * count. Running programs are counted apart from the
 * idle sessions (#6751), so a close that stops a build reads differently from
 * one that only ends idle prompts.
 */
function lossParts(liveCount: number, dirtyCount: number, runningCount = 0): string[] {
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
  return parts;
}

/**
 * The one sentence pattern of every multi-tab close dialog (#8440): "Closing
 * <subject> will <close N tabs, end M live sessions and discard K unsaved
 * editors>." then, when the tabs can go elsewhere, "<Moving them into …>
 * instead keeps every session." The panel, group and other-groups dialogs all
 * build their body here, so they read alike.
 */
function closeMessage(subject: string, losses: readonly string[], wayOut?: string): string {
  const close = `Closing ${subject} will ${joinWords(losses)}.`;
  return wayOut ? `${close} ${wayOut} instead keeps every session.` : close;
}

/** "group “Main”", "groups “Main” and “Prod”", "groups “A”, “B” and 3 more". */
function groupsSubject(names: readonly string[]): string {
  const quoted = joinWordsCapped(names.map(quoteName));
  return `${names.length === 1 ? "group" : "groups"} ${quoted}`;
}

/**
 * Count-aware body for a group close: programs stopped, live sessions ending
 * and unsaved editors lost, then, with a group to move into, the way out.
 */
function groupMessage(
  label: string,
  liveCount: number,
  dirtyCount: number,
  runningCount?: number,
  mergeName?: string
): string {
  return closeMessage(
    `group ${quoteName(label)}`,
    lossParts(liveCount, dirtyCount, runningCount),
    mergeName ? moveKeeps(mergeName) : undefined
  );
}

/** The group dialogs' way out (#8363): "Moving the tabs into “Main”". */
function moveKeeps(name: string): string {
  return `Moving the tabs into ${quoteName(name)}`;
}

/**
 * The primary label when the dialog can keep every session by moving the tabs
 * (#6750, #8363): "Merge into left panel", "Move tabs to “Main”". `undefined`
 * when there is nowhere to move them.
 */
function primaryMergeLabel(request: SessionCloseConfirmRequest): string | undefined {
  switch (request.kind) {
    case "panel":
      return request.mergeInto ? mergeLabel(request.mergeInto.place) : undefined;
    case "group":
      return request.mergeInto ? `Move tabs to ${quoteName(request.mergeInto.name)}` : undefined;
    case "groups":
      return `Move tabs to ${quoteName(request.keep.name)}`;
    default:
      return undefined;
  }
}

/** Count-aware body for a panel close: N tabs total, the programs, sessions and editors lost. */
function panelMessage(
  tabCount: number,
  liveCount: number,
  dirtyCount: number,
  runningCount?: number,
  mergePlace?: string
): string {
  const tabs = `close ${tabCount} tab${tabCount === 1 ? "" : "s"}`;
  const wayOut = mergePlace
    ? `Merging ${tabCount === 1 ? "it" : "them"} into ${panelName(mergePlace)}`
    : undefined;
  return closeMessage(
    "this panel",
    [tabs, ...lossParts(liveCount, dirtyCount, runningCount)],
    wayOut
  );
}

/** "the left panel", "the top right panel", "pane 2". */
function panelName(place: string): string {
  return /^Pane \d+$/.test(place) ? place.toLowerCase() : `the ${place.toLowerCase()} panel`;
}

/** The merge button: "Merge into left panel", "Merge into pane 2" (#6750). */
function mergeLabel(place: string): string {
  return `Merge into ${panelName(place).replace(/^the /, "")}`;
}

/**
 * The destructive secondary of a merge dialog: what closing ends (#6750,
 * #8363), else the plain close label ("Close panel", "Close group").
 */
function closeAndEndLabel(liveCount: number, dirtyCount: number, plain: string): string {
  if (liveCount > 0) {
    return `Close and end ${liveCount} session${liveCount === 1 ? "" : "s"}`;
  }
  return dirtyCount > 0 ? "Close and discard edits" : plain;
}
