import { toast } from "@/components/ui";
import { useEditorViews } from "@/components/ServiceEditor/editorView";
import type { LayoutConfig } from "@/types/connection";
import { getAllLeaves } from "@/utils/panelTree";
import type { ServiceKind } from "@/utils/serviceModel";
import { getComposedLayout, type LayoutViewState } from "./layoutHelpers";
import { sidebarShown, type UiChromeSlice } from "./slices/uiChromeSlice";

/**
 * The toasts of starting, stopping and restarting the services (#6248, #9820).
 *
 * One rule for tunnels and file servers alike: no loading toast while a run
 * changes (the row says Starting/Stopping), nothing while the service's row or
 * Activity is on screen (its state mark is the feedback), and one outcome toast
 * when neither is, such as a start from the palette with Services closed.
 *
 * The red "Couldn't start …" toasts are one per service.
 *
 * A failure toast belongs to its service: a new start of it takes the toast
 * over (the "Starting …" toast replaces it in place), and the service reaching
 * Running ends it, so after a Retry that worked no failure is left on screen.
 * While the service's row or Activity is on screen, that already says why it
 * failed, so no toast repeats it (#5859: feedback in place, a toast only when
 * it is not visible). Tunnels and file servers behave the same.
 */

/** What decides whether a service's failure is on screen already. */
export type ServiceScreen = LayoutViewState &
  Pick<UiChromeSlice, "sidebarCollapsed" | "sidebarNarrow" | "sidebarDrawerOpen"> & {
    sidebarView: string;
    layoutConfig: Pick<LayoutConfig, "sidebarVisible">;
  };

/** The toast id of each service's failure toast, by `kind:id`. */
const _failures = new Map<string, string | number>();

function keyOf(kind: ServiceKind, id: string): string {
  return `${kind}:${id}`;
}

/** Whether the window is hidden (minimised, another space): nothing in it is seen. */
function windowHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/**
 * Whether a panel shows the editor tab of the service `kind`/`id`: on its
 * Activity, or on any of its views when `anyView`.
 */
function editorShown(
  screen: ServiceScreen,
  kind: ServiceKind,
  id: string,
  anyView = false
): boolean {
  if (!anyView && useEditorViews.getState().views[id] !== "activity") return false;
  return getAllLeaves(getComposedLayout(screen).rootPanel).some((leaf) => {
    const tab = leaf.tabs.find((t) => t.id === leaf.activeTabId);
    if (!tab) return false;
    return kind === "tunnel"
      ? tab.contentType === "tunnel-editor" && tab.tunnelEditorMeta?.tunnelId === id
      : tab.contentType === "server-editor" && tab.serverEditorMeta?.serverId === id;
  });
}

/**
 * Whether the failure of service `kind`/`id` is on screen in place: the
 * Services sidebar (its row) or its Activity is showing. In a narrow window
 * the sidebar is a drawer, shown only while it is open (#8770, #8777).
 */
export function failureShownInPlace(screen: ServiceScreen, kind: ServiceKind, id: string): boolean {
  if (windowHidden()) return false;
  const sidebar =
    screen.layoutConfig.sidebarVisible && sidebarShown(screen) && screen.sidebarView === "services";
  return sidebar || editorShown(screen, kind, id);
}

/**
 * Tell how a start, stop or restart of service `kind`/`id` ended (#9820):
 * `title` says what happened ("Started “docs”"). Nothing is shown while its row
 * or its editor tab is on screen; elsewhere one toast per service tells it.
 */
export function showServiceOutcome(
  screen: ServiceScreen,
  kind: ServiceKind,
  id: string,
  title: string
): void {
  // Its editor's run control shows the new state on any of its views.
  if (failureShownInPlace(screen, kind, id) || editorShown(screen, kind, id, true)) return;
  // toast-policy: off-screen
  toast.success(title, { id: `service-outcome:${keyOf(kind, id)}` });
}

/**
 * Tell that service `kind`/`id` failed to start. `title` says what did not
 * happen ("Couldn't start “docs”"), `reason` why, and `retry` tries again
 * (the error toast form, #6903). `toastId` is the attempt's pending toast,
 * resolved in place into the failure (or dismissed when the failure is on
 * screen already).
 */
export function showServiceFailure(
  screen: ServiceScreen,
  kind: ServiceKind,
  id: string,
  title: string,
  options: { toastId?: string | number; reason?: unknown; retry?: () => void } = {}
): void {
  const key = keyOf(kind, id);
  const toastId = options.toastId ?? _failures.get(key);
  if (failureShownInPlace(screen, kind, id)) {
    if (toastId !== undefined) toast.dismiss(toastId);
    _failures.delete(key);
    return;
  }
  const shown = toast.failure({
    title,
    reason: options.reason,
    retry: options.retry,
    ...(toastId !== undefined ? { id: toastId } : {}),
  });
  _failures.set(key, shown);
}

/**
 * Take over the failure toast of service `kind`/`id` for a new attempt: the
 * caller shows its pending toast under the returned id, replacing the failure.
 */
export function takeServiceFailure(kind: ServiceKind, id: string): string | number | undefined {
  const key = keyOf(kind, id);
  const toastId = _failures.get(key);
  _failures.delete(key);
  return toastId;
}

/** End the failure toast of service `kind`/`id`, if one is showing. */
export function clearServiceFailure(kind: ServiceKind, id: string): void {
  const toastId = takeServiceFailure(kind, id);
  if (toastId !== undefined) toast.dismiss(toastId);
}

/**
 * End the failure toasts of the services of `kind` that now run, or are gone:
 * what they said is no longer true.
 */
export function clearFailuresOfRunning(
  kind: ServiceKind,
  states: Record<string, { status: string } | undefined>,
  running: string
): void {
  const prefix = `${kind}:`;
  for (const key of [..._failures.keys()]) {
    if (!key.startsWith(prefix)) continue;
    const id = key.slice(prefix.length);
    const status = states[id]?.status;
    if (status === undefined || status === running) clearServiceFailure(kind, id);
  }
}

/** Forget every failure toast (tests). */
export function resetServiceFailures(): void {
  _failures.clear();
}
