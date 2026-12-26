/**
 * Form editor side of carrying unsaved form state across a window move (#4500).
 *
 * "Move tabs" on window close hands every tab to another window. A form editor
 * (connection, tunnel, workspace, Settings) keeps its draft in component state,
 * so it registers a provider the move reads ({@link useFormDraftProvider}), and
 * the editor mounted for the moved tab in the destination window picks the
 * draft up again ({@link useCarriedFormDraft}) and stays dirty. The form editors
 * never save it on the way; the Settings panel auto-saves it as it would have
 * in the source window (#4758).
 *
 * The same hand-over keeps the draft when the editor re-mounts inside one
 * window (#9227): splitting a panel, collapsing a split, moving the tab to
 * another panel or tab group, or maximizing it mounts a new editor for the tab.
 * Such an in-window hand-over keeps typed secrets in memory (#9250); only a
 * draft that may leave the window has them cleared. Closing the zoom overlay
 * hands its draft back to the in-panel editor (#9250).
 */
import { useEffect, useRef, useState } from "react";
import { isTabInWindow } from "@/utils/tabInWindow";
import {
  forgetCarriedFormDraft,
  handBackFormDraft,
  hasFormDraftProvider,
  isLatestFormDraftProvider,
  peekCarriedFormDraft,
  readFormDraftInWindow,
  registerFormDraft,
  stashCarriedFormDraft,
  subscribeCarriedFormDraft,
  type FormDraftKind,
  type FormDraftReadOptions,
  type FormDraftSnapshot,
} from "@/utils/editorBufferRegistry";

/** How a form editor takes the draft the zoom overlay hands back on Restore (#9250). */
export interface FormDraftHandBack<T> {
  /** The draft kind the editor shows; a draft of another kind is ignored. */
  kind: FormDraftKind;
  /** Show `values` as the editor's unsaved values. They may hold typed secrets. */
  apply: (values: T) => void;
}

const IN_WINDOW: FormDraftReadOptions = { keepSecrets: true };

/**
 * Register `provider` as `tabId`'s form draft for the lifetime of the editor.
 * Read through a ref so the provider always sees the current values without
 * re-registering on every edit. The provider clears typed secrets unless it is
 * asked to keep them (`options.keepSecrets`, an in-window read, #9250).
 *
 * An editor that unmounts while its tab stays open, with no other editor of
 * the tab mounted, stashes its draft for the editor that mounts next for the
 * tab (#9227), the same way a window move carries it. The zoom overlay
 * unmounting while the in-panel editor stays hands its draft to `handBack`
 * of the in-panel editor (#9250), so edits made while maximized survive
 * Restore. Both keep typed secrets: they never leave this window's memory.
 */
export function useFormDraftProvider<T = Record<string, unknown>>(
  tabId: string,
  provider: (options: FormDraftReadOptions) => FormDraftSnapshot | null,
  handBack?: FormDraftHandBack<T>
) {
  const providerRef = useRef(provider);
  providerRef.current = provider;
  const handBackRef = useRef(handBack);
  handBackRef.current = handBack;
  useEffect(() => {
    const read = (options: FormDraftReadOptions) => providerRef.current(options);
    const receive = (draft: FormDraftSnapshot) => {
      const target = handBackRef.current;
      if (target && draft.kind === target.kind) target.apply(draft.values as T);
    };
    const unregister = registerFormDraft(tabId, read, receive);
    return () => {
      // The editor mounted last is the authoritative copy: the zoom overlay
      // while the tab is maximized. The in-panel editor it superseded hands
      // nothing back.
      const authoritative = isLatestFormDraftProvider(tabId, read);
      unregister();
      if (!isTabInWindow(tabId)) return;
      const draft = read(IN_WINDOW);
      if (hasFormDraftProvider(tabId)) {
        if (authoritative && draft) handBackFormDraft(tabId, draft);
        return;
      }
      if (draft) stashCarriedFormDraft(tabId, draft);
    };
  }, [tabId]);
}

/**
 * The unsaved draft for `tabId`, read once when the editor mounts, or `null`
 * for an editor with nothing to pick up. The draft is one carried in from
 * another window or stashed by this tab's editor that unmounted (#9227), else
 * the live draft of another editor of this tab that is still mounted while this
 * one first renders: the editor this one replaces when the tab is split or
 * moved inside the window, or the in-panel editor when this one is the zoom
 * overlay. The carried copy is forgotten once the editor has mounted, so it is
 * applied only once. A draft from this window keeps its typed secrets (#9250);
 * one carried in from another window never has any.
 */
export function useCarriedFormDraft<T>(tabId: string, kind: FormDraftKind): T | null {
  const [draft] = useState(() => {
    const carried = peekCarriedFormDraft(tabId, kind);
    if (carried) return carried as T;
    const live = readFormDraftInWindow(tabId);
    return live?.kind === kind ? (live.values as T) : null;
  });
  useEffect(() => forgetCarriedFormDraft(tabId), [tabId]);
  return draft;
}

/**
 * Call `onDraft` with a draft of `kind` carried in for `tabId` while the editor
 * is already mounted (#4760): a moved dirty Settings panel merged into the
 * destination window's existing Settings tab. Read through a ref so the
 * callback always sees the editor's current state.
 */
export function useLateCarriedFormDraft<T>(
  tabId: string,
  kind: FormDraftKind,
  onDraft: (values: T) => void
) {
  const onDraftRef = useRef(onDraft);
  onDraftRef.current = onDraft;
  useEffect(
    () =>
      subscribeCarriedFormDraft(tabId, (draft) => {
        if (draft.kind === kind) onDraftRef.current(draft.values as T);
      }),
    [tabId, kind]
  );
}
