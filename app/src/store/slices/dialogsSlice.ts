import { StateCreator } from "zustand";

import type { RecoveryWarning } from "@/types/connection";
import type { PasteConfirmDetails } from "@/components/Terminal/pasteSafety";

import type { AppState } from "../appStore";

/**
 * Dialogs domain slice (extracted under #2077 via #2300): the small,
 * self-contained confirmation/dialog state that is not tied to any
 * projection-migration domain — the large-paste confirmation, the
 * open-saved-file-in-tab confirmation, the export/import dialogs (incl. the
 * MobaXterm import), and the
 * corrupt-config recovery-warnings dialog — together with their open/close
 * setters. Extracted verbatim from the monolithic root store as a
 * behavior-preserving Zustand slice: every action still receives the shared
 * `set` typed against the full {@link AppState}, so the public store shape and
 * behavior are unchanged. Note that `loadFromBackend` (kept in the root store)
 * still populates {@link recoveryWarnings}/{@link recoveryDialogOpen} through
 * that same shared `set`. Mirrors the SSH tunnel slice (#2077) and the
 * embedded-server / macros / plugins / session-history / zoom / command-palette
 * / http-monitors slices (#2113/#2114/#2115/#2299/#2300).
 */

export interface DialogsSlice {
  // Large paste confirmation
  largePasteDialog: {
    open: boolean;
    charCount: number;
    onConfirm: (() => void) | null;
    /**
     * Set when the paste is multi-line and fans out to more than one broadcast
     * target (#3443): the dialog then names the target count before sending.
     */
    broadcastTargetCount?: number;
    /** Called when the paste is declined, so it can give up its input slot (#5026). */
    onCancel?: () => void;
    /** The paste text and why it asks, for the line count and preview (#6748). */
    details?: PasteConfirmDetails;
    /** Paste with line breaks replaced by spaces ("Paste as one line", #6748). */
    onConfirmOneLine?: () => void;
    /** Paste with control characters removed ("Paste without control characters", #7758). */
    onConfirmWithoutControlChars?: () => void;
  };
  /**
   * Ask before pasting. `broadcastTargetCount` (> 1) marks a multi-line
   * broadcast paste so the confirmation states how many terminals receive it.
   * `onCancel` runs when the user declines. `extra` carries the paste text,
   * the reason it asks and the "Paste as one line" action (#6748).
   */
  showLargePasteDialog: (
    charCount: number,
    onConfirm: () => void,
    broadcastTargetCount?: number,
    onCancel?: () => void,
    extra?: {
      details: PasteConfirmDetails;
      onConfirmOneLine?: () => void;
      onConfirmWithoutControlChars?: () => void;
    }
  ) => void;
  closeLargePasteDialog: () => void;

  // Open-saved-file-in-tab confirmation
  openSavedFileDialog: { open: boolean; filePath: string };
  showOpenSavedFileDialog: (filePath: string) => void;
  closeOpenSavedFileDialog: () => void;

  // Export/Import dialogs
  exportDialogOpen: boolean;
  setExportDialogOpen: (open: boolean) => void;
  importDialogOpen: boolean;
  importFileContent: string | undefined;
  /** The picked file's name, so a pivot to another dialog can name it (#8746). */
  importFileName: string | undefined;
  setImportDialog: (open: boolean, content?: string, fileName?: string) => void;
  /** The one-time MobaXterm import dialog (#4850), opened from Settings or the gear menu. */
  mobaxtermImportOpen: boolean;
  setMobaxtermImportOpen: (open: boolean) => void;
  /** The one-time PuTTY import dialog (#6583), opened from Settings. */
  puttyImportOpen: boolean;
  setPuttyImportOpen: (open: boolean) => void;

  // Recovery warnings from corrupt config files
  recoveryWarnings: RecoveryWarning[];
  recoveryDialogOpen: boolean;
  setRecoveryDialogOpen: (open: boolean) => void;
}

export const createDialogsSlice: StateCreator<AppState, [], [], DialogsSlice> = (set) => ({
  // Large paste confirmation
  largePasteDialog: { open: false, charCount: 0, onConfirm: null },
  showLargePasteDialog: (charCount, onConfirm, broadcastTargetCount, onCancel, extra) =>
    set({
      largePasteDialog: {
        open: true,
        charCount,
        onConfirm,
        ...(broadcastTargetCount !== undefined && broadcastTargetCount > 1
          ? { broadcastTargetCount }
          : {}),
        ...(onCancel ? { onCancel } : {}),
        ...(extra ? { details: extra.details } : {}),
        ...(extra?.onConfirmOneLine ? { onConfirmOneLine: extra.onConfirmOneLine } : {}),
        ...(extra?.onConfirmWithoutControlChars
          ? { onConfirmWithoutControlChars: extra.onConfirmWithoutControlChars }
          : {}),
      },
    }),
  closeLargePasteDialog: () =>
    set({ largePasteDialog: { open: false, charCount: 0, onConfirm: null } }),

  // Open-saved-file-in-tab confirmation
  openSavedFileDialog: { open: false, filePath: "" },
  showOpenSavedFileDialog: (filePath) => set({ openSavedFileDialog: { open: true, filePath } }),
  closeOpenSavedFileDialog: () => set({ openSavedFileDialog: { open: false, filePath: "" } }),

  // Export/Import dialogs
  exportDialogOpen: false,
  setExportDialogOpen: (open) => set({ exportDialogOpen: open }),
  importDialogOpen: false,
  importFileContent: undefined,
  importFileName: undefined,
  setImportDialog: (open, content, fileName) =>
    set({ importDialogOpen: open, importFileContent: content, importFileName: fileName }),
  mobaxtermImportOpen: false,
  setMobaxtermImportOpen: (open) => set({ mobaxtermImportOpen: open }),
  puttyImportOpen: false,
  setPuttyImportOpen: (open) => set({ puttyImportOpen: open }),

  // Recovery warnings from corrupt config files
  recoveryWarnings: [],
  recoveryDialogOpen: false,
  setRecoveryDialogOpen: (open) => set({ recoveryDialogOpen: open }),
});
