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
import { joinWordsCapped, quoteName } from "@/utils/joinWords";
import { windowCloseEndLabel, windowCloseRowDisconnects } from "@/utils/windowClose";
import { showEditorTab } from "@/utils/showEditorTab";
import { paneSessionCloseMessage } from "@/utils/paneSessionCloseCopy";
import { CloseLossList } from "./CloseLossList";
import { useCloseLossSaves } from "./useCloseLossSaves";
import { SavesIncompleteError, saveAllLabel } from "./closeLossSaveAll";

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
 *
 * The opt-in confirm before closing a background session's tab (#10158) is a
 * `tab` request with `keeps: "background"`: it says the tab only closes and
 * where the session keeps running, its Close tab is not the destructive red,
 * and its "Don't ask again" turns `confirmCloseBackgroundTab` back off.
 */
export function ConfirmSessionCloseDialog() {
  const request = useAppStore((s) => s.pendingSessionCloseConfirm);
  // Mounted per request, so a new close starts with nothing saved (#9148).
  return request ? <SessionCloseConfirm request={request} /> : null;
}

/** Props of {@link SessionCloseConfirm}. */
interface SessionCloseConfirmProps {
  request: SessionCloseConfirmRequest;
}

/** The confirm for one pending close. */
function SessionCloseConfirm({ request }: SessionCloseConfirmProps) {
  const setRequest = useAppStore((s) => s.setPendingSessionCloseConfirm);
  const closeTab = useAppStore((s) => s.closeTab);
  const removePanel = useAppStore((s) => s.removePanel);
  const closeTabGroup = useAppStore((s) => s.closeTabGroup);
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const saves = useCloseLossSaves();
  // Local, deferred checkbox state — committed only on confirm, discarded on cancel.
  const [dontAsk, setDontAsk] = useState(false);

  // The rows of a bulk close (#9148); a saved editor leaves them.
  const rows = request.kind === "tab" ? undefined : request.rows;
  const editors = (rows?.editors ?? []).filter((editor) => !saves.saved.has(editor.tabId));
  const dirtyCount = request.kind === "tab" ? 0 : rows ? editors.length : request.dirtyCount;

  const handleCancel = () => {
    setDontAsk(false);
    setRequest(null);
  };

  // A background session's tab whose close stops nothing only detaches it
  // (#10158): nothing is lost, and its opt-out is its own setting.
  const onlyDetaches =
    request.kind === "tab" && request.keeps === "background" && !request.automation;

  // A panel with a neighbour leads with "Merge into …" (#6750), and a group
  // close with "Move tabs to …" (#8363): either keeps every session, so the
  // destructive close becomes the secondary choice.
  const mergeLabelText = primaryMergeLabel(request);
  // Without one, unsaved editors make "Save all and close" the safe primary (#9148).
  const offerSaveAll = !mergeLabelText && editors.length > 0;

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
    if (dontAsk && onlyDetaches) {
      void updateSettingsWith((s) => ({ ...s, confirmCloseBackgroundTab: false }));
    } else if (dontAsk) {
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

  /** Save every unsaved editor, then close; a failed save closes nothing (#9148). */
  const handleSaveAll = async () => {
    if (!(await saves.saveAll(editors.map((editor) => editor.tabId)))) {
      throw new SavesIncompleteError();
    }
    handleConfirm();
  };

  const { title, message, confirmLabel, caption } = dialogCopy(request);
  // The opt-out only suppresses live-session prompts, so it is not offered when
  // the close would also discard unsaved editors, nor beside a merge, whose
  // dialog is a choice between keeping and ending the sessions.
  // Nor when it stops an automation: that asks whatever the choice (#9028).
  const offerDontAsk =
    !mergeLabelText &&
    (request.kind === "tab" ? !request.automation : dirtyCount === 0 && !request.automationCount);
  const closeLabel =
    request.kind === "tab"
      ? confirmLabel
      : closeAndEndLabel(
          request.liveCount,
          rows?.sessions.filter(windowCloseRowDisconnects).length ?? 0,
          dirtyCount,
          confirmLabel
        );

  return (
    <ConfirmDialog
      // While an editor's save asks its question, only that question shows (#9254).
      open={saves.asking === null}
      title={title}
      message={message}
      confirmLabel={mergeLabelText ?? (offerSaveAll ? saveAllLabel("close") : confirmLabel)}
      confirmVariant={mergeLabelText || offerSaveAll || onlyDetaches ? "primary" : "danger"}
      // Merge or Save all, the red close and Cancel do not fit one row of the
      // default width; the wide dialog keeps them on one line (#6750).
      size={mergeLabelText || offerSaveAll ? "lg" : undefined}
      onConfirm={mergeLabelText ? handleMerge : offerSaveAll ? handleSaveAll : handleConfirm}
      confirmErrorToast={!offerSaveAll}
      confirmDisabled={offerSaveAll && saves.busy}
      alternateAction={
        (mergeLabelText && request.kind !== "tab") || offerSaveAll
          ? { label: closeLabel, variant: "danger", onClick: handleConfirm }
          : undefined
      }
      onCancel={handleCancel}
      moreBelowRows={rows ? ".close-loss__row" : undefined}
      dontAskAgain={
        offerDontAsk
          ? { checked: dontAsk, onChange: setDontAsk, label: "Don't ask again" }
          : undefined
      }
      data-testid="confirm-session-close-dialog"
    >
      {rows && caption && (
        <CloseLossList
          caption={caption}
          sessions={rows.sessions}
          editors={editors}
          action="close"
          saves={saves}
          offerSaveAll={Boolean(mergeLabelText)}
          spaced
          onShowEditor={(tabId) => {
            handleCancel();
            showEditorTab(tabId);
          }}
        />
      )}
    </ConfirmDialog>
  );
}

/**
 * Title, body, confirm label and loss-list caption for each request kind. A
 * bulk close's body is one sentence on the decision (#9148): the shared loss
 * list below it names what is lost, so the body never counts it again.
 */
function dialogCopy(request: SessionCloseConfirmRequest): {
  title: string;
  message: string;
  confirmLabel: string;
  caption?: string;
} {
  switch (request.kind) {
    case "tab":
      return {
        title: "Close tab?",
        message: tabMessage(request),
        confirmLabel: "Close tab",
      };
    case "panel":
      return {
        title: "Close panel?",
        message: closeMessage(
          request.mergeInto
            ? `Merge ${request.tabCount === 1 ? "its tab" : "its tabs"} into ${panelName(request.mergeInto.place)}`
            : undefined,
          request.automationCount
        ),
        confirmLabel: "Close panel",
        caption: "If you close the panel:",
      };
    case "group":
      return {
        title: "Close group?",
        message: closeMessage(
          request.mergeInto ? moveInto(request.mergeInto.name) : undefined,
          request.automationCount
        ),
        confirmLabel: "Close group",
        caption: `If you close group ${quoteName(request.label)}:`,
      };
    case "groups": {
      const n = request.tabGroupIds.length;
      return {
        title: `Close ${n} other group${n === 1 ? "" : "s"}?`,
        message: closeMessage(moveInto(request.keep.name), request.automationCount),
        confirmLabel: n === 1 ? "Close group" : "Close groups",
        caption: `If you close ${groupsSubject(request.names)}:`,
      };
    }
    case "tabs":
      return {
        title: `Close ${request.tabCount} tabs?`,
        message: closeMessage(undefined, request.automationCount),
        confirmLabel: "Close tabs",
        caption: "If you close the tabs:",
      };
  }
}

/**
 * A single tab's body (#6751): names the running program when the shell
 * reported one, else says a program runs, else the plain live-session copy.
 * An agent session that is reconnecting may still run there (#8643): the
 * body says so instead of claiming a live session or a program the marks
 * last saw before the drop. An automation running in the tab is named too
 * (#9028): "Closing “Bash 2” stops “Deploy” (step 2 of 5)". When the close
 * ends no session (`keeps`), the body is about the automation only and says
 * what happens to the session instead (#9027). A live remote desktop's or
 * file browser's body says it only disconnects (#9542, #9550,
 * {@link paneSessionCloseMessage}), and names an upload it stops (#9557).
 */
function tabMessage(request: Extract<SessionCloseConfirmRequest, { kind: "tab" }>): string {
  const { label, running, agentReconnecting, automation, keeps, paneSession, paneTransfer } =
    request;
  const name = quoteName(label);
  if (paneSession && !keeps) return paneSessionCloseMessage(paneSession, label, paneTransfer);
  const andStops = automation ? ` and stops ${automation}` : "";
  if (keeps && automation) {
    return `Closing ${name} stops ${automation}.${keepsNote(keeps, request.host)}`;
  }
  // An opted-in confirm before detaching a background session (#10158).
  if (keeps === "background") {
    return `Closing ${name} only closes the tab.${keepsNote(keeps, request.host)}`;
  }
  if (agentReconnecting) {
    return `The session in ${name} may still run on the agent. Closing the tab ends it there${andStops}.`;
  }
  if (!running) {
    return automation
      ? `Closing ${name} stops ${automation} and ends its live session.`
      : `Closing ${name} will end its live session.`;
  }
  const what = running.program ? quoteName(running.program) : "A program";
  return `${what} is still running in ${name}. Closing the tab ends it${andStops}.`;
}

/**
 * What happens to the session of a tab whose close ends none (#9027). A
 * background session on an agent names the agent, `host` (#10158).
 */
function keepsNote(
  keeps: NonNullable<Extract<SessionCloseConfirmRequest, { kind: "tab" }>["keeps"]>,
  host?: string
): string {
  switch (keeps) {
    case "background":
      return host
        ? ` The session keeps running on ${host}.`
        : " The session keeps running in the background.";
    case "window":
      return " The session keeps running in the window that took it over; this tab only closes here.";
    case "desktop":
      return " The session keeps running in the other termiHub; this tab only closes here.";
    case "none":
      return "";
  }
}

/**
 * The one sentence of every multi-tab close dialog (#8440, #9148): with a way
 * out, "Merge its tabs into the left panel to keep everything, or close and lose
 * what's marked below."; without one, "Closing loses what's marked below."
 * Automations are not rows of the list, so the stop is said here (#9028).
 */
function closeMessage(wayOut: string | undefined, automationCount = 0): string {
  const decision = wayOut
    ? `${wayOut} to keep everything, or close and lose what's marked below.`
    : "Closing loses what's marked below.";
  if (automationCount === 0) return decision;
  return `${decision} It also stops ${automationCount} automation${automationCount === 1 ? "" : "s"}.`;
}

/** "group “Main”", "groups “Main” and “Prod”", "groups “A”, “B” and 3 more". */
function groupsSubject(names: readonly string[]): string {
  const quoted = joinWordsCapped(names.map(quoteName));
  return `${names.length === 1 ? "group" : "groups"} ${quoted}`;
}

/** The group dialogs' way out (#8363): "Move the tabs into “Main”". */
function moveInto(name: string): string {
  return `Move the tabs into ${quoteName(name)}`;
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

/** "the left panel", "the top right panel", "pane 2". */
function panelName(place: string): string {
  return /^Pane \d+$/.test(place) ? place.toLowerCase() : `the ${place.toLowerCase()} panel`;
}

/** The merge button: "Merge into left panel", "Merge into pane 2" (#6750). */
function mergeLabel(place: string): string {
  return `Merge into ${panelName(place).replace(/^the /, "")}`;
}

/**
 * The destructive secondary beside Merge, Move tabs or Save all: everything
 * closing destroys, in the window close's words (#6750, #8363, #9148): "Close,
 * end 2 sessions and discard 1 editor"; else the plain close label ("Close
 * panel", "Close group"). Of `liveCount`, the `disconnectCount` remote desktops
 * and file browsers only disconnect, and the label says so (#9592): "Close,
 * end 1 session and disconnect 1".
 */
function closeAndEndLabel(
  liveCount: number,
  disconnectCount: number,
  dirtyCount: number,
  plain: string
): string {
  return (
    windowCloseEndLabel("close", liveCount - disconnectCount, dirtyCount, false, disconnectCount) ??
    plain
  );
}
