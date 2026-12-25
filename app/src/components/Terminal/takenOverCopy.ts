import { t, tf } from "@/i18n/catalog";

/**
 * The copy of a session taken over by another termiHub or window (#8696).
 *
 * Every surface that describes this state (the notice strip of both variants,
 * the tab mark and the take-over toast) ends with the same sentence, which
 * uses the verb of the notice's **Reclaim** button. Build it here, never by
 * hand at the render site, so the surfaces cannot drift apart again.
 */
export function withReclaimHint(lead: string): string {
  return `${lead} ${t("terminal.evicted.paused")}`;
}

/** The tab mark's tooltip for a session another window controls. */
export function takenOverTabTooltip(windowName: string): string {
  return `${withReclaimHint(
    `${tf("terminal.evicted.windowStatus", { window: windowName })}.`
  )} ${t("terminal.evicted.focusWindow")}`;
}

/** The tab mark's accessible name for a session another window controls. */
export function takenOverTabLabel(windowName: string): string {
  return withReclaimHint(`${tf("terminal.evicted.windowStatus", { window: windowName })}.`);
}

/** The toast a window gets when another window takes its session over. */
export function takenOverToast(): string {
  return withReclaimHint(t("terminal.windowEvicted.toast"));
}
