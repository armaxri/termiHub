import { useCallback, type ReactElement } from "react";
import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import { tunnelDeleteConfirmMessage } from "@/utils/tunnelSummary";

/** State returned by {@link useTunnelDeleteConfirm}. */
export interface TunnelDeleteConfirm {
  /** Start deleting a tunnel: confirms first unless the user opted out. */
  requestDelete: (tunnelId: string) => void;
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
 * the tunnel and its companion hop under the same ids.
 */
export function useTunnelDeleteConfirm(): TunnelDeleteConfirm {
  const tunnels = useAppStore((s) => s.tunnels);
  const tunnelStates = useAppStore((s) => s.tunnelStates);
  const deleteTunnel = useAppStore((s) => s.deleteTunnel);

  const deletion = useUndoableDelete<string>({
    entity: "tunnel",
    describe: (tunnelId) => {
      const name = tunnels.find((tunnel) => tunnel.id === tunnelId)?.name ?? "";
      const effect = tunnelDeleteConfirmMessage(tunnels, tunnelStates, tunnelId);
      return effect
        ? { name, details: [effect], alwaysAsk: true }
        : { name, details: [t("service.delete.idle")] };
    },
    // The store owns the Undo toast and reports a failure itself.
    removal: {
      removeWithUndo: (tunnelId) => deleteTunnel(tunnelId, { undoable: true }),
    },
  });

  const request = deletion.request;
  const requestDelete = useCallback((tunnelId: string) => request(tunnelId), [request]);
  return { requestDelete, dialog: deletion.dialog };
}
