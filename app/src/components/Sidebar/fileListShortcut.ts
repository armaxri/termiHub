import { formatComboForDisplay, modKeyAccelerator } from "@/services/keybindings";
import type { FileListEditKey } from "@/utils/fileBrowserNav";
import { isMac } from "@/utils/platform";

/**
 * The key a row menu shows beside Copy, Cut, Paste or Delete (#6642), as the
 * running platform types it: Cmd+C / Ctrl+C, and Cmd+Backspace on macOS
 * (Finder's delete) or Delete elsewhere; a permanent delete is Option+Cmd+Backspace
 * (Finder's "Delete Immediately") or Shift+Delete (#8802). The list answers to all of them; see
 * the `fileList` keys in `services/localKeys.ts`.
 */
export function fileListShortcut(action: FileListEditKey): string {
  switch (action) {
    case "copy":
      return modKeyAccelerator("C");
    case "cut":
      return modKeyAccelerator("X");
    case "paste":
      return modKeyAccelerator("V");
    case "delete":
      return isMac() ? modKeyAccelerator("Backspace") : "Delete";
    case "deletePermanently":
      return isMac()
        ? formatComboForDisplay({ key: "Backspace", meta: true, alt: true })
        : "Shift+Delete";
  }
}
