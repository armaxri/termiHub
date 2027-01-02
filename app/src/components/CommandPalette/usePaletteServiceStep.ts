import { useCallback } from "react";
import { openServiceEditor } from "@/components/ServiceEditor/openServiceEditor";
import { useFileServerUsePort } from "@/components/ServicesSidebar/useFileServerActions";
import { useTunnelUsePort } from "@/components/ServicesSidebar/useTunnelActions";
import { told, useServiceStepRunner } from "@/hooks/useServiceNextStep";
import { useAppStore } from "@/store/appStore";
import type { ServiceModel, ServiceNextStep } from "@/utils/serviceModel";
import type { PaletteServiceStep } from "./paletteServiceEntries";

/**
 * How the palette takes a service's next step (#8500): with the one runner its
 * row and its Activity take it with, "Use 8081" listening on 8081 and starting.
 */
export function usePaletteServiceStep(): PaletteServiceStep {
  const run = useServiceStepRunner();
  const tunnelUsePort = useTunnelUsePort();
  const serverUsePort = useFileServerUsePort();
  const reconnectTunnel = useAppStore((s) => s.reconnectTunnel);
  const restartEmbeddedServer = useAppStore((s) => s.restartEmbeddedServer);
  return useCallback(
    (model: ServiceModel, step: ServiceNextStep) => {
      const { kind, name } = model;
      const tunnel = kind === "tunnel";
      const sshConnectionId = tunnel
        ? useAppStore.getState().tunnels.find((item) => item.id === model.id)?.sshConnectionId
        : undefined;
      return run(model, step, {
        edit: (id, field) => openServiceEditor(kind, id, "settings", field),
        listenOn: tunnel ? tunnelUsePort : serverUsePort,
        sshConnectionId,
        // Applies the saved changes (#6774), as its row's Restart does.
        restart: (id) =>
          tunnel
            ? reconnectTunnel(id)
            : told("restart", name, restartEmbeddedServer(id), { kind, id }),
      });
    },
    [run, tunnelUsePort, serverUsePort, reconnectTunnel, restartEmbeddedServer]
  );
}
