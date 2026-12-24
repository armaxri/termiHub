import { openServiceEditor } from "@/components/ServiceEditor/openServiceEditor";
import { useCallback } from "react";
import { toast } from "@/components/ui";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import type { ServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { t } from "@/i18n/catalog";
import { newId } from "@/services/transport/ids";
import { useAppStore } from "@/store/appStore";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import { deleteFailedTitle } from "@/utils/deleteWording";
import { serviceDeleteEffect } from "@/utils/serviceDelete";
import type { ServiceModel } from "@/utils/serviceModel";
import { isServiceActive, serverServiceState } from "@/utils/serviceState";
import { quoteName } from "@/utils/joinWords";

/** Whether `config` signs clients in with a password (kept in the credential store). */
function hasPassword(config: EmbeddedServerConfig): boolean {
  return !!config.httpAuth || config.ftpAuth?.type === "credentials";
}

/**
 * "Use 8081" beside "Port 8080 is already in use" (#6063): listen on `port`
 * and start. Its row, its Activity and the palette (#8500) all take it.
 */
export function useFileServerUsePort(): (id: string, port: number) => Promise<void> {
  const servers = useAppStore((s) => s.embeddedServers);
  const saveEmbeddedServer = useAppStore((s) => s.saveEmbeddedServer);
  const start = useAppStore((s) => s.startEmbeddedServer);
  return useCallback(
    async (id: string, port: number) => {
      const server = servers.find((item) => item.id === id);
      if (!server) return;
      // Without the host: the backend keeps the stored one.
      const { host: _stored, ...rest } = server;
      await saveEmbeddedServer({ ...rest, port });
      await start(id);
    },
    [servers, saveEmbeddedServer, start]
  );
}

type ModelOf = (id: string) => Pick<ServiceModel, "name" | "counters">;

/** What the rows of the file servers do, and their delete dialog. */
export function useFileServerActions(
  modelOf: ModelOf,
  requestLifecycle: ServiceLifecycleConfirm["request"]
) {
  const servers = useAppStore((s) => s.embeddedServers);
  const states = useAppStore((s) => s.embeddedServerStates);
  const saveEmbeddedServer = useAppStore((s) => s.saveEmbeddedServer);
  const deleteEmbeddedServer = useAppStore((s) => s.deleteEmbeddedServer);
  const start = useAppStore((s) => s.startEmbeddedServer);
  const stopEmbeddedServer = useAppStore((s) => s.stopEmbeddedServer);
  const restartEmbeddedServer = useAppStore((s) => s.restartEmbeddedServer);
  const openServerEditorTab = useAppStore((s) => s.openServerEditorTab);
  // Its editor, on Settings or on Activity (#6028, slice 9), as the palette opens it.
  const edit = useCallback((id: string) => openServiceEditor("fileServer", id, "settings"), []);
  const activity = useCallback((id: string) => openServiceEditor("fileServer", id, "activity"), []);

  const duplicate = useCallback(
    async (id: string) => {
      const original = servers.find((server) => server.id === id);
      if (!original) return;
      const copy: EmbeddedServerConfig = {
        ...original,
        id: newId("srv"),
        name: `Copy of ${original.name}`,
        autoStart: false,
      };
      // The password stays with the original, so a copy that needs one opens in
      // the editor instead of being saved in a state that cannot start.
      if (hasPassword(original)) {
        openServerEditorTab(null, { copyOf: id });
        return;
      }
      try {
        await saveEmbeddedServer(copy);
      } catch (err) {
        toast.failure({ title: `Couldn't duplicate ${quoteName(original.name)}`, reason: err });
      }
    },
    [servers, saveEmbeddedServer, openServerEditorTab]
  );

  const usePort = useFileServerUsePort();

  const stop = useCallback(
    (id: string) => requestLifecycle("stop", modelOf(id), () => stopEmbeddedServer(id)),
    [requestLifecycle, modelOf, stopEmbeddedServer]
  );
  const restart = useCallback(
    (id: string) => requestLifecycle("restart", modelOf(id), () => restartEmbeddedServer(id)),
    [requestLifecycle, modelOf, restartEmbeddedServer]
  );

  // Delete stops a running server, so that one always asks (#1393). Like a
  // tunnel (#6076) it can be undone, so an idle one asks with "Don't ask
  // again": the one delete flow (#7909).
  const deletion = useUndoableDelete<string>({
    entity: "fileServer",
    describe: (id) => {
      const state = serverServiceState(states[id]?.status);
      const open = states[id]?.stats.activeConnections ?? 0;
      return {
        name: servers.find((server) => server.id === id)?.name ?? "",
        details: [serviceDeleteEffect(state, open), t("service.delete.folder")],
        alwaysAsk: isServiceActive(state),
      };
    },
    // The store shows the Undo toast; a failure is reported here.
    removal: {
      removeWithUndo: (id) =>
        deleteEmbeddedServer(id).catch((err: unknown) => {
          const name = servers.find((server) => server.id === id)?.name ?? "";
          toast.failure({ title: deleteFailedTitle("fileServer", name), reason: err });
        }),
    },
  });

  return {
    start,
    stop,
    restart,
    edit,
    activity,
    duplicate,
    usePort,
    remove: deletion.request,
    deleteDialog: deletion.dialog,
  };
}
