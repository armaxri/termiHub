import { create } from "zustand";
import { revealSidebarView } from "@/services/sidebarFocus";

/** Recent's "Quick connect…": its toolbar action and its command share the name (#10100). */
export const QUICK_CONNECT_LABEL = "Quick connect…";

/**
 * A quick connect asked for outside Recent sessions (#10100), e.g. by the
 * palette's "Quick connect…" or a key bound to it, and not taken up yet.
 * Recent sessions takes it: it opens its quick-connect field, focused.
 */
export interface QuickConnectRequest {
  requested: boolean;
  request: () => void;
  take: () => void;
}

export const useQuickConnectRequest = create<QuickConnectRequest>((set) => ({
  requested: false,
  request: () => set({ requested: true }),
  take: () => set({ requested: false }),
}));

/**
 * Show Recent sessions and open its quick-connect field, focused (#10100): the
 * same field its toolbar's "Quick connect…" opens.
 */
export function openQuickConnect(): void {
  revealSidebarView("recent-sessions");
  useQuickConnectRequest.getState().request();
}
