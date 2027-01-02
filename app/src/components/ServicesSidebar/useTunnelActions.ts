import { openServiceEditor } from "@/components/ServiceEditor/openServiceEditor";
import type { EditorField } from "@/components/ServiceEditor/editorView";
import { useCallback } from "react";
import { toast } from "@/components/ui";
import type { ServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { useTunnelDeleteConfirm } from "@/hooks/useTunnelDeleteConfirm";
import { useAppStore } from "@/store/appStore";
import { newId } from "@/services/transport/ids";
import type { TunnelConfig } from "@/types/tunnel";
import type { ServiceModel } from "@/utils/serviceModel";
import { quoteName } from "@/utils/joinWords";
import { isServiceActive, tunnelServiceState } from "@/utils/serviceState";
import { moveServicePort } from "./servicePortMove";

/** `tunnel`, listening on another port. */
function withLocalPort(tunnel: TunnelConfig, localPort: number): TunnelConfig {
  const { tunnelType } = tunnel;
  switch (tunnelType.type) {
    case "local":
      return {
        ...tunnel,
        tunnelType: { type: "local", config: { ...tunnelType.config, localPort } },
      };
    case "dynamic":
      return {
        ...tunnel,
        tunnelType: { type: "dynamic", config: { ...tunnelType.config, localPort } },
      };
    case "remote":
      return tunnel;
  }
}

/** The port `tunnel` listens on here; a remote tunnel listens on its server. */
function localPortOf(tunnel: TunnelConfig): number | undefined {
  const { tunnelType } = tunnel;
  if (tunnelType.type === "remote") return undefined;
  const { localPort } = tunnelType.config;
  return typeof localPort === "number" ? localPort : undefined;
}

/**
 * "Use 8081" beside "Port 8080 is already in use" (#6063): listen on `port`
 * and start, with the changed port told and undoable (#10147). Its row, its
 * Activity and the palette (#8500) all take it.
 */
export function useTunnelUsePort(): (id: string, port: number) => Promise<void> {
  const tunnels = useAppStore((s) => s.tunnels);
  const start = useAppStore((s) => s.startTunnel);
  const stop = useAppStore((s) => s.stopTunnel);
  const saveTunnel = useAppStore((s) => s.saveTunnel);
  return useCallback(
    async (id: string, port: number) => {
      const tunnel = tunnels.find((item) => item.id === id);
      const from = tunnel && localPortOf(tunnel);
      if (!tunnel || from === undefined) return;
      await moveServicePort({
        name: tunnel.name,
        from,
        to: port,
        save: (next) => saveTunnel(withLocalPort(tunnel, next)),
        start: () => start(id),
        active: () =>
          isServiceActive(tunnelServiceState(useAppStore.getState().tunnelStates[id]?.status)),
        stop: () => stop(id),
      });
    },
    [tunnels, saveTunnel, start, stop]
  );
}

type ModelOf = (id: string) => Pick<ServiceModel, "name" | "counters">;

/** What the rows of the tunnels do. */
export function useTunnelActions(
  modelOf: ModelOf,
  requestLifecycle: ServiceLifecycleConfirm["request"],
  /** Runs once a bulk delete starts (#9698): the list clears its selection. */
  onBulkDeleted?: () => void
) {
  const tunnels = useAppStore((s) => s.tunnels);
  const start = useAppStore((s) => s.startTunnel);
  const stopTunnel = useAppStore((s) => s.stopTunnel);
  const reconnectTunnel = useAppStore((s) => s.reconnectTunnel);
  const saveTunnel = useAppStore((s) => s.saveTunnel);
  // Confirm + Undo, shared with the connection editor's SSH tunnels
  // (#5158, #5216).
  const {
    requestDelete,
    requestDeleteMany,
    dialog: deleteDialog,
  } = useTunnelDeleteConfirm(onBulkDeleted);

  // Its editor, on Settings or on Activity (#6028, slice 9), as the palette opens it.
  const edit = useCallback(
    (id: string, field?: EditorField) => openServiceEditor("tunnel", id, "settings", field),
    []
  );
  const activity = useCallback((id: string) => openServiceEditor("tunnel", id, "activity"), []);

  const stop = useCallback(
    (id: string) => requestLifecycle("stop", modelOf(id), () => stopTunnel(id)),
    [requestLifecycle, modelOf, stopTunnel]
  );
  const restart = useCallback(
    (id: string) => requestLifecycle("restart", modelOf(id), () => reconnectTunnel(id)),
    [requestLifecycle, modelOf, reconnectTunnel]
  );

  const duplicate = useCallback(
    (id: string) => {
      const original = tunnels.find((tunnel) => tunnel.id === id);
      if (!original) return;
      // A copy keeps where it runs, and is its own tunnel: it starts by hand and
      // is not a second hop of the original's parent (#6028, F-4).
      const { companionOf: _chain, ...rest } = original;
      const copy = {
        ...rest,
        id: newId("tun"),
        name: `Copy of ${original.name}`,
        autoStart: false,
        startWithConnection: false,
      };
      // The copy's row is the confirmation (#5859).
      saveTunnel(copy).catch((err: unknown) =>
        toast.failure({ title: `Couldn't duplicate ${quoteName(original.name)}`, reason: err })
      );
    },
    [tunnels, saveTunnel]
  );

  const usePort = useTunnelUsePort();

  return {
    start,
    stop,
    restart,
    edit,
    activity,
    duplicate,
    usePort,
    remove: requestDelete,
    removeMany: requestDeleteMany,
    deleteDialog,
  };
}
