import { useCallback, type ReactElement } from "react";
import { t, tf } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import type { DeleteFocus } from "@/utils/deleteFocus";
import { findCompanion } from "@/utils/tunnelChain";
import { isServiceActive, tunnelServiceState } from "@/utils/serviceState";
import { tunnelDeleteConfirmMessage } from "@/utils/tunnelSummary";
import { serviceBulkDeleteDescription } from "./serviceBulkDelete";

/** State returned by {@link useTunnelDeleteConfirm}. */
export interface TunnelDeleteConfirm {
  /**
   * Start deleting a tunnel: confirms first unless the user opted out. `focus`
   * is where focus goes after it and its Undo (#9723).
   */
  requestDelete: (tunnelId: string, focus?: DeleteFocus) => void;
  /**
   * Start deleting several tunnels (#9698): always confirms, once, and one
   * Undo brings them all back. One id deletes as {@link requestDelete} does.
   */
  requestDeleteMany: (tunnelIds: readonly string[], focus?: DeleteFocus) => void;
  /** The delete confirmation; render it once. */
  dialog: ReactElement;
}

/**
 * The tunnel delete, shared by every place that deletes a tunnel (the Services
 * view and the connection editor's SSH tunnels, #5158 / #5216), through the one
 * delete flow (#7909). An active teardown, a chained-pair cascade or a
 * companion delete always confirms, with no opt-out. A plain idle delete
 * confirms with "Don't ask again". Every delete is undoable:
 * `deleteTunnel(id, { undoable: true })` shows the Undo toast, which re-creates
 * the tunnel and its companion hop under the same ids. A bulk delete (#9698)
 * always confirms and goes through `deleteTunnels`, with one Undo.
 */
export function useTunnelDeleteConfirm(
  /** Runs once a bulk delete starts, e.g. to clear the selection it came from. */
  onBulkDeleted?: () => void
): TunnelDeleteConfirm {
  const tunnels = useAppStore((s) => s.tunnels);
  const tunnelStates = useAppStore((s) => s.tunnelStates);
  const deleteTunnel = useAppStore((s) => s.deleteTunnel);
  const deleteTunnels = useAppStore((s) => s.deleteTunnels);

  const deletion = useUndoableDelete<readonly string[]>({
    entity: "tunnel",
    describe: (tunnelIds) => {
      const nameOf = (id: string) => tunnels.find((tunnel) => tunnel.id === id)?.name ?? "";
      if (tunnelIds.length > 1) {
        return serviceBulkDeleteDescription(
          "tunnel",
          tunnelIds.map((id) => {
            const target = tunnels.find((tunnel) => tunnel.id === id);
            const companion = target ? findCompanion(tunnels, id) : undefined;
            return {
              name: nameOf(id),
              running: isServiceActive(tunnelServiceState(tunnelStates[id]?.status)),
              note: target?.companionOf
                ? t("service.delete.hop")
                : companion && tf("service.delete.parent", { name: companion.name }),
            };
          })
        );
      }
      const [tunnelId] = tunnelIds;
      const effect = tunnelDeleteConfirmMessage(tunnels, tunnelStates, tunnelId);
      const name = nameOf(tunnelId);
      return effect
        ? { name, details: [effect], alwaysAsk: true }
        : { name, details: [t("service.delete.idle")] };
    },
    // The store owns the Undo toast and reports a failure itself.
    removal: {
      removeWithUndo: (tunnelIds) =>
        tunnelIds.length > 1
          ? deleteTunnels(tunnelIds)
          : deleteTunnel(tunnelIds[0], { undoable: true }),
    },
    onDeleted: (tunnelIds) => {
      if (tunnelIds.length > 1) onBulkDeleted?.();
    },
  });

  const request = deletion.request;
  const requestDelete = useCallback(
    (tunnelId: string, focus?: DeleteFocus) => request([tunnelId], focus),
    [request]
  );
  const requestDeleteMany = useCallback(
    (tunnelIds: readonly string[], focus?: DeleteFocus) => {
      if (tunnelIds.length > 0) request(tunnelIds, focus);
    },
    [request]
  );
  return { requestDelete, requestDeleteMany, dialog: deletion.dialog };
}
