import { useEffect } from "react";
import {
  dismissModalStaleToasts,
  hideOffersForDialog,
  restoreOffersAfterDialog,
  toast,
} from "./toast";

/** An open modal dialog: the shared `Modal` and any other `aria-modal` dialog. */
const OPEN_MODAL_SELECTOR = '[aria-modal="true"]';

/** The modal dialogs open right now. */
function openModals(): Set<Element> {
  return new Set(document.querySelectorAll(OPEN_MODAL_SELECTOR));
}

/**
 * Dismiss the toasts raised with `dismissOnModal` whenever a dialog opens
 * (#5665): their offer is stale once a dialog takes over. The success/info
 * confirmations still showing go too (#5830): old feedback never mixes with
 * the new decision the dialog asks for. Undo offers (a toast with a button)
 * are hidden instead and come back, with their remaining lifetime, once the
 * dialog that hid them closes (#5914): an unrelated dialog never takes a
 * recovery away, and a dialog under it closing first never brings it back
 * over the open one. Errors and loading toasts stay.
 * Watches the DOM rather than the `Modal` component so every dialog counts,
 * whatever opened it.
 */
export function useDismissOnModalOpen(): void {
  useEffect(() => {
    let open = openModals();
    const check = () => {
      const now = openModals();
      const closed = Array.from(open).some((dialog) => !now.has(dialog));
      const opened = Array.from(now).filter((dialog) => !open.has(dialog));
      open = now;
      if (closed) restoreOffersAfterDialog((dialog) => now.has(dialog as Element));
      const newest = opened[opened.length - 1];
      if (newest) {
        dismissModalStaleToasts();
        hideOffersForDialog(newest);
        toast.dismissTransient();
      }
    };
    const mutations = new MutationObserver(check);
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-modal"],
    });
    return () => mutations.disconnect();
  }, []);
}
