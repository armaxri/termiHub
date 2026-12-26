/**
 * Where each remote-desktop tab's file route stands, for surfaces outside the
 * tab (#9288).
 *
 * The route (`remote_desktop_file_channel`) is resolved by the tab itself
 * (`useRemoteDesktopFiles`), which the toolbar's Files popover reads. The File
 * browser sidebar shows the same tab's empty state, so it needs the same
 * answer: with a ready route it offers "Browse remote files", with an
 * unavailable one it gives the route's own reason. The tab publishes its route
 * here, keyed by tab id, and clears it when it unmounts. Per window,
 * session-only, never persisted.
 */

import { useEffect } from "react";
import { create } from "zustand";
import type { RemoteDesktopFilesStatus } from "@/hooks/useRemoteDesktopFiles";

/** One remote-desktop tab's file route. */
export interface RemoteDesktopFileRoute {
  /** The graphical session the route belongs to. */
  sessionId: string;
  /** The route as the tab last resolved it. */
  files: RemoteDesktopFilesStatus;
}

interface RemoteDesktopFileRouteState {
  /** Published routes, keyed by remote-desktop tab id. */
  routes: Record<string, RemoteDesktopFileRoute>;
  /** Record (or replace) the route of `tabId`. */
  setRoute: (tabId: string, route: RemoteDesktopFileRoute) => void;
  /** Forget the route of `tabId`. */
  clearRoute: (tabId: string) => void;
}

export const useRemoteDesktopFileRouteStore = create<RemoteDesktopFileRouteState>((set) => ({
  routes: {},
  setRoute: (tabId, route) => set((s) => ({ routes: { ...s.routes, [tabId]: route } })),
  clearRoute: (tabId) =>
    set((s) => {
      if (!(tabId in s.routes)) return s;
      const routes = { ...s.routes };
      delete routes[tabId];
      return { routes };
    }),
}));

/** The published route of `tabId`, or `null` when the tab has none. */
export function remoteDesktopFileRoute(
  routes: Record<string, RemoteDesktopFileRoute>,
  tabId: string | null | undefined
): RemoteDesktopFileRoute | null {
  if (!tabId) return null;
  return routes[tabId] ?? null;
}

/** Whether `tabId` has a file route that is ready to browse. */
export function isRemoteDesktopFileRouteReady(
  routes: Record<string, RemoteDesktopFileRoute>,
  tabId: string | null | undefined
): boolean {
  return remoteDesktopFileRoute(routes, tabId)?.files.status === "ready";
}

/**
 * Publish the route of remote-desktop tab `tabId` while it is mounted: the
 * latest `files` of its session, nothing while it has no session.
 */
export function usePublishRemoteDesktopFileRoute(
  tabId: string,
  sessionId: string | null,
  files: RemoteDesktopFilesStatus
): void {
  useEffect(() => {
    const store = useRemoteDesktopFileRouteStore.getState();
    if (sessionId) store.setRoute(tabId, { sessionId, files });
    else store.clearRoute(tabId);
  }, [tabId, sessionId, files]);
  useEffect(() => () => useRemoteDesktopFileRouteStore.getState().clearRoute(tabId), [tabId]);
}
