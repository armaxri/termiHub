/**
 * Live registry of file-editor buffers, keyed by tab id (#4412).
 *
 * A file editor keeps its buffer in React component state, so the store cannot
 * see unsaved text on its own. Moving a window's tabs to another window (the
 * "Move tabs" choice when closing a window) must carry that text along, so every
 * mounted file editor registers a provider here that returns its current buffer.
 *
 * The connection, tunnel and workspace form editors and the Settings panel
 * register a form draft provider instead (#4500, #4758): it returns the editor's
 * unsaved form values with any typed secret cleared (see
 * `app/src/utils/formDraftSecrets.ts`), except for a read that stays in this
 * window ({@link readFormDraftInWindow}, #9250). A dirty editor with no provider registered
 * (it is not mounted) cannot hand over its unsaved state: it blocks the move
 * until the user explicitly saves or discards it.
 *
 * The same registry keeps unsaved state when an editor tab re-mounts inside
 * one window (#9227): splitting a panel, collapsing a split, moving a tab to
 * another panel or tab group and maximizing all mount a new editor for the
 * tab. A new editor reads the unsaved state of a still-mounted editor of the
 * same tab while it first renders, and an editor that unmounts while its tab
 * stays open stashes it like a window move does ({@link stashCarriedBuffer},
 * {@link stashCarriedFormDraft}). It is dropped when the tab closes
 * ({@link forgetTabBuffers}).
 */

/** A snapshot of one file editor's buffer at the moment it is read. */
export interface EditorBufferSnapshot {
  /** The current buffer text, including unsaved edits. */
  content: string;
  /**
   * The path the buffer belongs to. For a scratch buffer that was saved via
   * Save As this is the chosen path, not the synthetic scratch name.
   */
  filePath: string;
  /** Whether the buffer is still an unsaved scratch buffer (no file on disk). */
  scratch: boolean;
  /** Whether the buffer holds unsaved changes. */
  dirty: boolean;
}

type BufferProvider = () => EditorBufferSnapshot | null;

/** The buffer an unmounting editor hands back to the tab's remaining editor (#9227). */
export interface EditorBufferHandBack {
  /** The current buffer text. */
  content: string;
  /** The text last read from or written to disk. */
  savedContent: string | null;
}

interface BufferEntry {
  read: BufferProvider;
  receive?: (handBack: EditorBufferHandBack) => void;
}

/**
 * Every mounted editor of a tab, oldest first. A tab has two while it is
 * maximized: the in-panel editor and the zoom overlay's.
 */
const providers = new Map<string, BufferEntry[]>();

function addEntry<T>(map: Map<string, T[]>, tabId: string, entry: T): () => void {
  map.set(tabId, [...(map.get(tabId) ?? []), entry]);
  return () => {
    const rest = (map.get(tabId) ?? []).filter((e) => e !== entry);
    if (rest.length > 0) map.set(tabId, rest);
    else map.delete(tabId);
  };
}

/**
 * Register the buffer provider for `tabId`. Returns an unregister function that
 * removes only this provider, so a second instance of the same tab (the zoom
 * overlay) unmounting cannot drop the other instance's registration.
 *
 * `receive` takes the buffer of another editor of the same tab that unmounts
 * while this one stays (the zoom overlay closing, #9227).
 */
export function registerEditorBuffer(
  tabId: string,
  provider: BufferProvider,
  receive?: (handBack: EditorBufferHandBack) => void
): () => void {
  return addEntry(providers, tabId, { read: provider, receive });
}

/**
 * Read `tabId`'s current buffer, or `null` when no editor is registered for it
 * or the editor has not loaded a buffer yet. With two editors mounted, the one
 * mounted last answers.
 */
export function readEditorBuffer(tabId: string): EditorBufferSnapshot | null {
  const entries = providers.get(tabId);
  return entries?.[entries.length - 1]?.read() ?? null;
}

/** Whether an editor is mounted for `tabId`. */
export function hasEditorBuffer(tabId: string): boolean {
  return (providers.get(tabId)?.length ?? 0) > 0;
}

/**
 * Hand an unmounting editor's buffer to the editor of `tabId` mounted last
 * (#9227). Returns whether an editor took it.
 */
export function handBackEditorBuffer(tabId: string, handBack: EditorBufferHandBack): boolean {
  const entries = providers.get(tabId) ?? [];
  const target = entries[entries.length - 1];
  if (!target?.receive) return false;
  target.receive(handBack);
  return true;
}

const carried = new Map<string, string>();

/**
 * Hold the unsaved text of an editor moved in from another window, or of one
 * re-mounting in this window (#9227), until the editor mounted for `tabId`
 * takes it.
 */
export function stashCarriedBuffer(tabId: string, content: string): void {
  carried.set(tabId, content);
}

/** Take (and forget) the unsaved text carried in for `tabId`, if any. */
export function takeCarriedBuffer(tabId: string): string | null {
  const content = carried.get(tabId);
  carried.delete(tabId);
  return content ?? null;
}

import type { FormDraftKind, FormDraftSnapshot } from "@/types/window";

export type { FormDraftKind, FormDraftSnapshot };

/**
 * How a form draft is read (#9250). A draft that may leave the window ("Move
 * tabs") is read with every typed secret cleared. A draft read for another
 * editor of the same tab in this window (a split, a move to another panel, the
 * zoom overlay opening or closing) keeps them: it stays in this window's
 * memory, is never persisted and never crosses to another window.
 */
export interface FormDraftReadOptions {
  /**
   * Keep typed secrets in the snapshot. Only for an in-window re-mount: the
   * snapshot must not be persisted or handed to another window.
   */
  keepSecrets: boolean;
}

type FormDraftProvider = (options: FormDraftReadOptions) => FormDraftSnapshot | null;

interface FormDraftEntry {
  read: FormDraftProvider;
  receive?: (draft: FormDraftSnapshot) => void;
}

/** Every mounted form editor of a tab, oldest first (see {@link providers}). */
const draftProviders = new Map<string, FormDraftEntry[]>();

const LEAVES_WINDOW: FormDraftReadOptions = { keepSecrets: false };
const IN_WINDOW: FormDraftReadOptions = { keepSecrets: true };

/**
 * Register the form draft provider for `tabId` (#4500). The provider returns
 * `null` while the form holds no unsaved changes. Returns an unregister
 * function that removes only this provider, like {@link registerEditorBuffer}.
 *
 * `receive` takes the draft of another form editor of the same tab that
 * unmounts while this one stays (the zoom overlay closing, #9250).
 */
export function registerFormDraft(
  tabId: string,
  provider: FormDraftProvider,
  receive?: (draft: FormDraftSnapshot) => void
): () => void {
  return addEntry(draftProviders, tabId, { read: provider, receive });
}

/**
 * Read `tabId`'s current form draft, or `null` when no form editor is
 * registered. With two editors mounted, the one mounted last answers. Every
 * typed secret is cleared: this is the read for a draft that may leave the
 * window.
 */
export function readFormDraft(tabId: string): FormDraftSnapshot | null {
  const entries = draftProviders.get(tabId);
  return entries?.[entries.length - 1]?.read(LEAVES_WINDOW) ?? null;
}

/**
 * Like {@link readFormDraft}, but typed secrets are kept (#9250). Only for
 * another editor of the same tab in this window: never persist the result or
 * hand it to another window.
 */
export function readFormDraftInWindow(tabId: string): FormDraftSnapshot | null {
  const entries = draftProviders.get(tabId);
  return entries?.[entries.length - 1]?.read(IN_WINDOW) ?? null;
}

/** Whether a form editor is mounted for `tabId`. */
export function hasFormDraftProvider(tabId: string): boolean {
  return (draftProviders.get(tabId)?.length ?? 0) > 0;
}

/**
 * Whether `provider` is the form editor of `tabId` mounted last: the one
 * {@link readFormDraft} answers from, and the authoritative copy while the tab
 * is maximized (the zoom overlay).
 */
export function isLatestFormDraftProvider(tabId: string, provider: FormDraftProvider): boolean {
  const entries = draftProviders.get(tabId);
  return entries?.[entries.length - 1]?.read === provider;
}

/**
 * Hand an unmounting form editor's draft to the form editor of `tabId` mounted
 * last (#9250): the in-panel editor when the zoom overlay closes. Returns
 * whether an editor took it. In-window only, so the draft may hold secrets.
 */
export function handBackFormDraft(tabId: string, draft: FormDraftSnapshot): boolean {
  const entries = draftProviders.get(tabId) ?? [];
  const target = entries[entries.length - 1];
  if (!target?.receive) return false;
  target.receive(draft);
  return true;
}

const carriedDrafts = new Map<string, FormDraftSnapshot>();

/**
 * Hold the unsaved draft of a form editor moved in from another window, or of
 * one re-mounting in this window (#9227), until the editor mounted for `tabId`
 * takes it (#4500). Held in memory only; a re-mount's draft keeps its typed
 * secrets (#9250), a moved-in draft never has any.
 */
export function stashCarriedFormDraft(tabId: string, draft: FormDraftSnapshot): void {
  carriedDrafts.set(tabId, draft);
}

/**
 * The draft carried in for `tabId` when it is of `kind`, without forgetting it.
 * An editor reads it while it first renders (React may render more than once
 * before committing) and calls {@link forgetCarriedFormDraft} once mounted.
 */
export function peekCarriedFormDraft(
  tabId: string,
  kind: FormDraftKind
): Record<string, unknown> | null {
  const draft = carriedDrafts.get(tabId);
  return draft && draft.kind === kind ? draft.values : null;
}

/** Forget the draft carried in for `tabId`, once its editor has mounted. */
export function forgetCarriedFormDraft(tabId: string): void {
  carriedDrafts.delete(tabId);
}

type CarriedDraftListener = (draft: FormDraftSnapshot) => void;

const carriedDraftListeners = new Map<string, CarriedDraftListener>();

/**
 * Listen for drafts carried in for `tabId` after its editor has mounted
 * (#4760). A moved dirty Settings panel whose destination already shows
 * Settings is merged into that existing tab rather than opening a second one,
 * so its draft arrives at an editor that has already read its mount-time draft.
 * Returns an unsubscribe function that removes only this listener.
 */
export function subscribeCarriedFormDraft(
  tabId: string,
  listener: CarriedDraftListener
): () => void {
  carriedDraftListeners.set(tabId, listener);
  return () => {
    if (carriedDraftListeners.get(tabId) === listener) carriedDraftListeners.delete(tabId);
  };
}

/**
 * Hand `draft` to the existing tab `tabId` (#4760): straight to its mounted
 * editor when one is listening, otherwise held like {@link stashCarriedFormDraft}
 * until an editor mounts for the tab and takes it.
 */
export function deliverCarriedFormDraft(tabId: string, draft: FormDraftSnapshot): void {
  const listener = carriedDraftListeners.get(tabId);
  if (listener) {
    listener(draft);
    return;
  }
  carriedDrafts.set(tabId, draft);
}

/**
 * Forget the unsaved buffer or draft stashed for `tabId` (#9227). Called when
 * the tab leaves the window, so a stash no editor took cannot outlive its tab.
 */
export function forgetTabBuffers(tabId: string): void {
  carried.delete(tabId);
  carriedDrafts.delete(tabId);
}

/**
 * Drop every registration and carried buffer or draft. Test-only reset hook.
 *
 * @internal Test-only hook; no production code calls it.
 */
export function clearEditorBuffers(): void {
  providers.clear();
  carried.clear();
  draftProviders.clear();
  carriedDrafts.clear();
  carriedDraftListeners.clear();
}
