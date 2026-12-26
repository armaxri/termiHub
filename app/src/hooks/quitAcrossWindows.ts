/**
 * One quit decision across windows (#9150).
 *
 * A quit (or a restart termiHub starts) used to raise a separate, unfocused
 * dialog in every window that would lose something, and after one was
 * answered termiHub waited silently for the hidden rest. Now the window that
 * leads the quit (the one focused when it began, `quit_lead_window`) shows the
 * one "Quit termiHub?" dialog. Every other window that would lose something
 * sends its losses there and keeps the backend waiting (`quit_window_prompting`)
 * without a dialog of its own. The lead lists each window under its heading,
 * saves an editor of another window by asking that window to run the editor's
 * own save, and on Quit tells the other windows to agree. Cancel cancels the
 * quit everywhere through the backend, as before.
 *
 * The windows talk through broadcast events that name their addressee, as the
 * show-tab request does (#8683). A window whose losses the lead does not
 * acknowledge in time asks in its own dialog, focused, so a quit can never
 * wait on a dialog nobody sees.
 */
import { emit } from "@tauri-apps/api/event";
import { focusWindow, quitLeadWindow, quitWindowReady } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import type { WindowCloseRequest } from "@/types/window";
import { clock, type TimerHandle } from "@/utils/clock";
import { saveEditorTab, type EditorSaveResult } from "@/utils/editorSave";
import { errorMessage } from "@/utils/errorMessage";
import { frontendError } from "@/utils/frontendLog";

/** Another window → the lead: what it would lose to the quit. */
export const QUIT_LOSSES_EVENT = "app-quit-window-losses";
/** The lead → that window: its losses are listed in the lead's dialog. */
export const QUIT_LOSSES_LISTED_EVENT = "app-quit-window-losses-listed";
/** The lead → the window that owns an editor: save it with its own save. */
export const QUIT_SAVE_EDITOR_EVENT = "app-quit-save-editor";
/** That window → the lead: how the save went. */
export const QUIT_EDITOR_SAVED_EVENT = "app-quit-editor-saved";
/** The lead → the window that records: the quit is off, save the recording. */
export const QUIT_SAVE_RECORDING_EVENT = "app-quit-save-recording";
/** The lead → the windows it listed: the user chose Quit, agree to it. */
export const QUIT_CONFIRMED_EVENT = "app-quit-confirmed";

/**
 * How long a window waits for the lead to list its losses before it asks in
 * its own dialog instead (a lead still loading, or gone). Well inside the
 * backend's wait for a window that said it is prompting, which is unbounded.
 */
export const QUIT_LEAD_LISTS_WITHIN_MS = 3000;

/** The payload of {@link QUIT_LOSSES_EVENT}. */
export interface QuitLossesMessage {
  lead: string;
  from: string;
  request: WindowCloseRequest;
}

/** The payload of {@link QUIT_LOSSES_LISTED_EVENT} and {@link QUIT_SAVE_RECORDING_EVENT}. */
export interface QuitAddressedMessage {
  to: string;
}

/** The payload of {@link QUIT_SAVE_EDITOR_EVENT}. */
export interface QuitSaveEditorMessage {
  to: string;
  from: string;
  id: string;
  tabId: string;
}

/** The payload of {@link QUIT_EDITOR_SAVED_EVENT}. */
export interface QuitEditorSavedMessage {
  to: string;
  id: string;
  result: EditorSaveResult;
}

/** The payload of {@link QUIT_CONFIRMED_EVENT}. */
export interface QuitConfirmedMessage {
  labels: string[];
}

/** Why a save in another window did not finish: the quit ended first. */
const QUIT_SAVE_ABANDONED = "The quit was cancelled before the save finished.";

function thisWindow(): string {
  return useAppStore.getState().windowLabel;
}

/**
 * Send one window-to-window message. Each caller passes its own `emit` with
 * the event's constant, so the event-name contract (#4344) sees every name.
 */
function send(event: string, emitIt: () => Promise<void>): void {
  // `emit` may throw synchronously outside Tauri; a lost message must not
  // break the quit, so it is logged only.
  Promise.resolve()
    .then(emitIt)
    .catch((err: unknown) => {
      frontendError("app_quit", `Sending ${event} failed: ${errorMessage(err)}`);
    });
}

/** Bring this window to the front: it shows the quit's dialog. */
export function raiseThisWindow(): void {
  focusWindow(thisWindow()).catch((err: unknown) => {
    frontendError("app_quit", `Bringing the quit dialog to the front failed: ${errorMessage(err)}`);
  });
}

// ── A window that does not lead the quit ─────────────────────────────────

/** The lead this window sent its losses to, while the quit is pending. */
let delegated: { lead: string; askHere: TimerHandle | undefined } | null = null;

/**
 * Send this window's losses to the lead (#9150) instead of raising a dialog.
 * `askHere` runs when the lead does not list them in time.
 */
export function sendLossesToLead(
  lead: string,
  request: WindowCloseRequest,
  askHere: () => void
): void {
  endDelegation();
  const timer = clock.setTimeout(() => {
    if (delegated?.lead !== lead) return;
    delegated = null;
    frontendError("app_quit", `${lead} did not list this window's losses; asking here`);
    askHere();
  }, QUIT_LEAD_LISTS_WITHIN_MS);
  delegated = { lead, askHere: timer };
  const message: QuitLossesMessage = { lead, from: thisWindow(), request };
  send(QUIT_LOSSES_EVENT, () => emit(QUIT_LOSSES_EVENT, message));
}

/** Forget the hand-off: the quit was answered, cancelled or asked again. */
export function endDelegation(): void {
  if (delegated) clock.clearTimeout(delegated.askHere);
  delegated = null;
}

/** The lead listed this window's losses: it no longer needs to ask here. */
export function handleLossesListed(message: QuitAddressedMessage): void {
  if (message.to !== thisWindow() || !delegated) return;
  clock.clearTimeout(delegated.askHere);
  delegated = { ...delegated, askHere: undefined };
}

/** The user chose Quit in the lead's dialog: agree for this window. */
export async function handleQuitConfirmed(message: QuitConfirmedMessage): Promise<void> {
  if (!message.labels.includes(thisWindow())) return;
  endDelegation();
  try {
    await quitWindowReady();
  } catch (err) {
    frontendError("app_quit", `Agreeing to the quit failed: ${errorMessage(err)}`);
  }
}

/** Save one of this window's editors for the lead's dialog, with its own save. */
export async function handleSaveEditorRequest(message: QuitSaveEditorMessage): Promise<void> {
  if (message.to !== thisWindow()) return;
  const result = await saveEditorTab(message.tabId);
  const reply: QuitEditorSavedMessage = { to: message.from, id: message.id, result };
  send(QUIT_EDITOR_SAVED_EVENT, () => emit(QUIT_EDITOR_SAVED_EVENT, reply));
}

/**
 * Save this window's recording: stop the one that runs (its save prompt
 * opens), or reopen the save of one that waits (#5818). The quit dialog's
 * "Save recording…" runs it in the window that records.
 */
export function saveRecordingHere(): void {
  const store = useAppStore.getState();
  if (store.recording) store.stopRecording();
  else store.setRecordingSaveOpen(true);
}

/** The lead's "Save recording…" for this window: the quit is off; save it here. */
export function handleSaveRecordingRequest(message: QuitAddressedMessage): void {
  if (message.to !== thisWindow()) return;
  endDelegation();
  raiseThisWindow();
  saveRecordingHere();
}

// ── The window that leads the quit ───────────────────────────────────────

/**
 * Another window's losses arrived: list them under its heading and say so. A
 * message that arrives after the quit ended (it was cancelled meanwhile) is
 * dropped, so no dialog opens for a quit nobody waits on.
 */
export async function handleLossesFromWindow(message: QuitLossesMessage): Promise<void> {
  if (message.lead !== thisWindow() || message.from === thisWindow()) return;
  try {
    if ((await quitLeadWindow()) !== thisWindow()) return;
  } catch (err) {
    frontendError("app_quit", `Reading which window leads the quit failed: ${errorMessage(err)}`);
    return;
  }
  useAppStore.getState().setQuitWindowLosses(message.from, message.request);
  const reply: QuitAddressedMessage = { to: message.from };
  send(QUIT_LOSSES_LISTED_EVENT, () => emit(QUIT_LOSSES_LISTED_EVENT, reply));
  raiseThisWindow();
}

/** Tell the windows the lead listed that the user chose Quit. */
export function confirmQuitInWindows(labels: string[]): void {
  if (labels.length === 0) return;
  const message: QuitConfirmedMessage = { labels };
  send(QUIT_CONFIRMED_EVENT, () => emit(QUIT_CONFIRMED_EVENT, message));
}

/** Ask window `label` to save its recording; the caller cancelled the quit. */
export function saveRecordingInWindow(label: string): void {
  const message: QuitAddressedMessage = { to: label };
  send(QUIT_SAVE_RECORDING_EVENT, () => emit(QUIT_SAVE_RECORDING_EVENT, message));
}

const pendingSaves = new Map<string, (result: EditorSaveResult) => void>();
let saveCounter = 0;

/** Save editor `tabId` of window `label` with that editor's own save. */
function saveEditorInWindow(label: string, tabId: string): Promise<EditorSaveResult> {
  saveCounter += 1;
  const id = `${thisWindow()}-${saveCounter}`;
  return new Promise((resolve) => {
    pendingSaves.set(id, resolve);
    const message: QuitSaveEditorMessage = { to: label, from: thisWindow(), id, tabId };
    send(QUIT_SAVE_EDITOR_EVENT, () => emit(QUIT_SAVE_EDITOR_EVENT, message));
  });
}

/** A save the lead asked another window for finished. */
export function handleEditorSaved(message: QuitEditorSavedMessage): void {
  if (message.to !== thisWindow()) return;
  const resolve = pendingSaves.get(message.id);
  pendingSaves.delete(message.id);
  resolve?.(message.result);
}

/** The quit ended: saves still waiting on other windows do not count. */
export function abandonPendingSaves(): void {
  for (const resolve of pendingSaves.values()) {
    resolve({ saved: false, reason: QUIT_SAVE_ABANDONED });
  }
  pendingSaves.clear();
}

/**
 * The key of an editor of another window in the dialog's saves: tab ids are
 * only unique within one window. An editor of this window keeps its tab id.
 */
export function otherWindowEditorKey(label: string, tabId: string): string {
  return `${label}\u0000${tabId}`;
}

/** Save the editor a saves key names: here, or in the window it belongs to. */
export function saveEditorAcrossWindows(key: string): Promise<EditorSaveResult> {
  const split = key.indexOf("\u0000");
  if (split < 0) return saveEditorTab(key);
  return saveEditorInWindow(key.slice(0, split), key.slice(split + 1));
}

/** Test seam: forget every hand-off and pending save. */
export function resetQuitAcrossWindowsForTests(): void {
  endDelegation();
  pendingSaves.clear();
  saveCounter = 0;
}
