import { announce } from "@/services/announcer";
import { tf } from "@/i18n/catalog";
import { toast } from "./toast";
import { getToastHistory } from "./toastHistory";
import { getStackEntries, getStackHeldFailureIds, getStackOverflow } from "./toastStackModel";

/**
 * "Dismiss all" (#9499): take down every toast on screen or waiting to show,
 * except loading toasts (work in progress keeps its toast; it resolves in place
 * into a result). After a network blip several persistent failures stack up
 * behind "+N more", and each used to need its own close button.
 *
 * Every toast goes through `toast.dismiss(id)`, as its close button would, so
 * nothing leaves "Recent notifications": each entry keeps its standing buttons
 * there. The toasts off the stack (held back so a failure or a button stays in
 * view, queued while the stack is docked, or an offer hidden behind a dialog)
 * go first, found by their history entries: taking a toast in view down first
 * would bring one of them back on screen for a moment.
 *
 * Screen readers hear "N notifications dismissed, still in Recent
 * notifications". Returns how many toasts it took down.
 */
export function dismissAllToasts(): number {
  const entries = getStackEntries();
  const onStack = new Set(entries.map((e) => e.id));
  const heldFailures = new Set(getStackHeldFailureIds());
  const offStack = new Set<string | number>();
  for (const { id } of getToastHistory().entries) {
    if (onStack.has(id)) continue;
    if (toast.isActive(id) || heldFailures.has(id)) offStack.add(id);
  }
  const inView = entries.filter((e) => e.kind !== "loading").map((e) => e.id);
  for (const id of offStack) toast.dismiss(id);
  for (const id of inView) toast.dismiss(id);
  const count = offStack.size + inView.length;
  if (count > 0) {
    announce(
      count === 1
        ? tf("toast.dismissAll.announce.one", { count })
        : tf("toast.dismissAll.announce.other", { count })
    );
  }
  return count;
}

/** How many toasts {@link dismissAllToasts} would take down now. */
export function dismissableToastCount(): number {
  return getStackOverflow().dismissable;
}
