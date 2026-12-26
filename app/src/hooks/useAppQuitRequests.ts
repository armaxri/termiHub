import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useAppStore } from "@/store/appStore";
import { MAIN_WINDOW_LABEL } from "@/types/window";
import {
  quitLeadWindow,
  quitRequestReason,
  quitWindowListening,
  quitWindowPrompting,
  quitWindowReady,
} from "@/services/api";
import type { QuitReason, WindowCloseRequest } from "@/types/window";
import { errorMessage } from "@/utils/errorMessage";
import { flushDebouncedWrites } from "@/utils/debouncedWrites";
import { flushPendingDeletes } from "@/utils/undoableDelete";
import { frontendError } from "@/utils/frontendLog";
import { clock, type TimerHandle } from "@/utils/clock";
import { subscribeGuarded, useTauriListener } from "./useTauriListener";
import {
  QUIT_CONFIRMED_EVENT,
  QUIT_EDITOR_SAVED_EVENT,
  QUIT_LOSSES_EVENT,
  QUIT_LOSSES_LISTED_EVENT,
  QUIT_SAVE_EDITOR_EVENT,
  QUIT_SAVE_RECORDING_EVENT,
  abandonPendingSaves,
  endDelegation,
  handleEditorSaved,
  handleLossesFromWindow,
  handleLossesListed,
  handleQuitConfirmed,
  handleSaveEditorRequest,
  handleSaveRecordingRequest,
  raiseThisWindow,
  sendLossesToLead,
  type QuitAddressedMessage,
  type QuitConfirmedMessage,
  type QuitEditorSavedMessage,
  type QuitLossesMessage,
  type QuitSaveEditorMessage,
} from "./quitAcrossWindows";

/** Backend event: an explicit app quit (Cmd+Q / menu Quit) needs this window's answer. */
export const APP_QUIT_REQUESTED_EVENT = "app-quit-requested";
/** Backend event: a pending app quit was cancelled in some window. */
export const APP_QUIT_CANCELLED_EVENT = "app-quit-cancelled";

/**
 * Whether this window asks about the services at quit (#6028): the main window,
 * or a window whose label is not known (outside Tauri). A quit after the main
 * window was closed does not ask about them.
 */
function ownsServices(): boolean {
  try {
    return getCurrentWindow().label === MAIN_WINDOW_LABEL;
  } catch {
    return true;
  }
}

/**
 * How long the pre-quit writes may take before this window tells the backend
 * it is still working on its answer (#7304). The backend stops waiting for a
 * window that has not acknowledged the quit within 5 s — and then quits
 * without that window's decision dialog.
 */
export const QUIT_FLUSH_ACK_AFTER_MS = 1000;
/** After this long the pre-quit writes are given up on, so a quit cannot hang. */
export const QUIT_FLUSH_GIVE_UP_AFTER_MS = 30_000;

/**
 * Write what still waits before the quit is answered: deletes inside their undo
 * window (#5158) and the last change of the layout or the session (#6094).
 *
 * The answer used to wait for these writes with no acknowledgement in between,
 * so a slow write (a busy disk, a network home) made the backend drop the
 * window as unresponsive and quit past its decision dialog (#7304). A write
 * that takes more than a moment is now acknowledged first; one that fails or
 * never ends is logged and the quit goes on to ask the user.
 */
async function flushBeforeQuit(): Promise<void> {
  const writes = (async () => {
    await flushPendingDeletes();
    await flushDebouncedWrites();
  })().catch((err: unknown) => {
    frontendError(
      "app_quit",
      `Writing pending changes before the quit failed: ${errorMessage(err)}`
    );
  });
  const ackTimer = clock.setTimeout(() => {
    // "Prompting" is the backend's "this window is on it": keep waiting for me.
    quitWindowPrompting().catch((err: unknown) => {
      frontendError("app_quit", `Acknowledging the app quit failed: ${errorMessage(err)}`);
    });
  }, QUIT_FLUSH_ACK_AFTER_MS);
  let giveUpTimer: TimerHandle | undefined;
  const gaveUp = new Promise<boolean>((resolve) => {
    giveUpTimer = clock.setTimeout(() => resolve(true), QUIT_FLUSH_GIVE_UP_AFTER_MS);
  });
  try {
    if (await Promise.race([writes.then(() => false), gaveUp])) {
      frontendError("app_quit", "Pending changes were still being written; quitting goes on");
    }
  } finally {
    clock.clearTimeout(ackTimer);
    clock.clearTimeout(giveUpTimer);
  }
}

/**
 * Why every window is asked (#8569): an app quit, or a restart termiHub starts
 * ("Restart to update", "Restore and restart"). A failed lookup counts as a
 * quit, which asks the same question.
 */
async function currentQuitReason(): Promise<QuitReason> {
  try {
    return (await quitRequestReason()) ?? "quit";
  } catch (err) {
    frontendError("app_quit", `Reading why the app quits failed: ${errorMessage(err)}`);
    return "quit";
  }
}

/**
 * The window that shows the quit's one dialog (#9150). `null` when the lookup
 * fails or names none: then every window asks for itself, as before.
 */
async function currentQuitLead(): Promise<string | null> {
  try {
    return await quitLeadWindow();
  } catch (err) {
    frontendError("app_quit", `Reading which window leads the quit failed: ${errorMessage(err)}`);
    return null;
  }
}

/**
 * Ask in this window's own dialog, brought to the front: the window that
 * leads the quit did not list this window's losses (#9150).
 */
async function askInThisWindow(reason: QuitReason): Promise<void> {
  try {
    const store = useAppStore.getState();
    if (answersAppQuit(store.pendingWindowClose?.mode)) return;
    if (store.prepareAppQuit(ownsServices(), reason) === "ready") {
      await quitWindowReady();
      return;
    }
    raiseThisWindow();
  } catch (err) {
    frontendError("app_quit", `Asking about the quit in this window failed: ${errorMessage(err)}`);
  }
}

/** Whether the dialog up in this window answers an app-wide quit or restart (#8569). */
function answersAppQuit(mode: WindowCloseRequest["mode"]): boolean {
  return mode !== undefined && mode !== "close";
}

/**
 * Answer an app quit request for this window (#4296). A window with nothing to
 * lose agrees straight away. One that would lose a non-persistent session or
 * an unsaved editor tells the backend it is prompting, so the quit waits for
 * the user, and the decision is made in one place (#9150): the window that
 * leads the quit raises the close decision dialog in quit mode, brought to the
 * front, and every other window sends its losses there instead of raising a
 * hidden dialog of its own. A repeated request while the quit dialog is
 * already up only re-acknowledges it (and re-sends the losses, which replace
 * the ones listed, so dialogs never stack).
 *
 * A restart termiHub starts (#8569) arrives the same way and is answered the
 * same way; only the dialog's words follow the reason. The pending writes are
 * flushed first, so the tab layout survives the restart too.
 */
export async function handleAppQuitRequested(): Promise<void> {
  await flushBeforeQuit();
  const reason = await currentQuitReason();
  const store = useAppStore.getState();
  try {
    if (answersAppQuit(store.pendingWindowClose?.mode)) {
      await quitWindowPrompting();
      return;
    }
    const lead = await currentQuitLead();
    if (lead === null || lead === store.windowLabel) {
      if (store.prepareAppQuit(ownsServices(), reason) === "ready") {
        await quitWindowReady();
      } else {
        await quitWindowPrompting();
        if (lead !== null) raiseThisWindow();
      }
      return;
    }
    const request = store.assessAppQuit(ownsServices(), reason);
    if (!request) {
      endDelegation();
      await quitWindowReady();
      return;
    }
    await quitWindowPrompting();
    sendLossesToLead(lead, request, () => void askInThisWindow(reason));
  } catch (err) {
    frontendError("multi_window", `Answering the app quit request failed: ${errorMessage(err)}`);
  }
}

/**
 * Report that this window's quit listener is registered, and answer a quit that
 * is already waiting on it (#5106). Tauri delivers an event only to listeners
 * that exist when it is emitted, so a window that was still loading when Cmd+Q
 * fanned out never saw the request; without this it would be skipped.
 */
export async function catchUpOnPendingQuit(): Promise<void> {
  try {
    if (await quitWindowListening()) await handleAppQuitRequested();
  } catch (err) {
    frontendError("multi_window", `Checking for a pending app quit failed: ${errorMessage(err)}`);
  }
}

/** Drop this window's quit dialog after the quit was cancelled elsewhere (#4296). */
export function handleAppQuitCancelled(): void {
  const store = useAppStore.getState();
  if (answersAppQuit(store.pendingWindowClose?.mode)) store.setPendingWindowClose(null);
  // The one dialog lists other windows' losses (#9150): they go with it.
  store.clearQuitWindowLosses();
  endDelegation();
  abandonPendingSaves();
}

/**
 * Route explicit app quits (Cmd+Q, the app menu's Quit) through the same
 * detach-vs-terminate decision a window close uses (#4296). The backend holds
 * the exit until every window agreed, including one that was still loading
 * when the quit began (#5106).
 */
export function useAppQuitRequests(): void {
  useEffect(() => {
    let active = true;
    const dispose = subscribeGuarded(
      async () => {
        const unlisten = await listen<void>(APP_QUIT_REQUESTED_EVENT, () => {
          if (active) void handleAppQuitRequested();
        });
        // Only once the listener exists: a request emitted from here on reaches
        // it, and one emitted before is answered by the catch-up (#5106).
        if (active) void catchUpOnPendingQuit();
        return unlisten;
      },
      "app_quit",
      // eslint-disable-next-line copy/copy-style -- event name in a log label, not copy
      `"${APP_QUIT_REQUESTED_EVENT}"`
    );
    return () => {
      active = false;
      dispose();
    };
  }, []);
  useTauriListener<void>(APP_QUIT_CANCELLED_EVENT, handleAppQuitCancelled, "app_quit");
  // One quit decision across windows (#9150).
  useTauriListener<QuitLossesMessage>(
    QUIT_LOSSES_EVENT,
    (message) => void handleLossesFromWindow(message),
    "app_quit"
  );
  useTauriListener<QuitAddressedMessage>(QUIT_LOSSES_LISTED_EVENT, handleLossesListed, "app_quit");
  useTauriListener<QuitConfirmedMessage>(
    QUIT_CONFIRMED_EVENT,
    (message) => void handleQuitConfirmed(message),
    "app_quit"
  );
  useTauriListener<QuitSaveEditorMessage>(
    QUIT_SAVE_EDITOR_EVENT,
    (message) => void handleSaveEditorRequest(message),
    "app_quit"
  );
  useTauriListener<QuitEditorSavedMessage>(QUIT_EDITOR_SAVED_EVENT, handleEditorSaved, "app_quit");
  useTauriListener<QuitAddressedMessage>(
    QUIT_SAVE_RECORDING_EVENT,
    handleSaveRecordingRequest,
    "app_quit"
  );
}
