import { useAppStore } from "@/store/appStore";
import { revealSidebarView } from "@/services/sidebarFocus";
import { serviceProblems, type ServiceModel } from "@/utils/serviceModel";
import { needsLook } from "@/utils/serviceRows";

/**
 * "Show this service" requests to the Services list (#10148), as
 * `remoteAgentReveal` carries them to Connections: a request made while the
 * Services view is not mounted waits for the list to mount and subscribe.
 * UI-only, nothing is persisted.
 */
type RevealListener = (serviceId: string) => void;

const listeners = new Set<RevealListener>();
/** A request made while no list listened, for the next one that does. */
let pending: string | null = null;

/** Ask the Services list to show `serviceId`. */
export function requestServiceReveal(serviceId: string): void {
  if (listeners.size === 0) {
    pending = serviceId;
    return;
  }
  for (const listener of listeners) listener(serviceId);
}

/** Listen for reveal requests; returns the unsubscribe function. */
export function subscribeServiceReveal(listener: RevealListener): () => void {
  listeners.add(listener);
  if (pending !== null) {
    const serviceId = pending;
    pending = null;
    listener(serviceId);
  }
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Show one service (#10148): the Services view, with the search and the
 * "Show only" chip that hide its row cleared, its group and folders opened and
 * its row focused, where its reason and fix are. The status-bar chip uses it,
 * as the Agents chip uses `showRemoteAgent` and the Plugins chip `showPlugin`.
 * A Services view that already shows stays open.
 */
export function showService(serviceId: string): void {
  const { layoutConfig, updateLayoutConfig } = useAppStore.getState();
  if (!layoutConfig.sidebarVisible) updateLayoutConfig({ sidebarVisible: true });
  revealSidebarView("services");
  requestServiceReveal(serviceId);
}

/**
 * The service a click on the Services chip shows (#10148): the first that
 * needs a look or reconnects, in the order the list's "Show only" counts use
 * (errors first), each kind in the list's order. None when all is well.
 */
export function serviceToShow(models: readonly ServiceModel[]): ServiceModel | undefined {
  const marked = models.filter((model) => needsLook(model) || model.health === "reconnecting");
  for (const { id } of serviceProblems(marked)) {
    const first = marked.find((model) => model.health === id);
    if (first) return first;
  }
  return marked[0];
}
