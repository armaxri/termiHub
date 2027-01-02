import { openServiceEditor } from "@/components/ServiceEditor/openServiceEditor";
import type { EditorField } from "@/components/ServiceEditor/editorView";
import { useCallback } from "react";
import { toast } from "@/components/ui";
import { useUndoableDelete } from "@/hooks/useUndoableDelete";
import type { DeleteFocus } from "@/utils/deleteFocus";
import type { ServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { t } from "@/i18n/catalog";
import { newId } from "@/services/transport/ids";
import { useAppStore } from "@/store/appStore";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import { deleteFailedManyTitle, deleteFailedTitle } from "@/utils/deleteWording";
import { serviceBulkDeleteDescription } from "@/hooks/serviceBulkDelete";
import { serviceDeleteEffect } from "@/utils/serviceDelete";
import type { ServiceModel } from "@/utils/serviceModel";
import { isServiceActive, serverServiceState } from "@/utils/serviceState";
import { quoteName } from "@/utils/joinWords";
import { told } from "@/hooks/useServiceNextStep";
import { moveServicePort } from "./servicePortMove";

/** Whether `config` signs clients in with a password (kept in the credential store). */
function hasPassword(config: EmbeddedServerConfig): boolean {
  return !!config.httpAuth || config.ftpAuth?.type === "credentials";
}

/**
 * "Use 8081" beside "Port 8080 is already in use" (#6063): listen on `port`
 * and start, with the changed port told and undoable (#10147). Its row, its
 * Activity and the palette (#8500) all take it. Rejects when the start failed,
 * for the caller to tell.
 */
export function useFileServerUsePort(): (id: string, port: number) => Promise<void> {
  const servers = useAppStore((s) => s.embeddedServers);
  const saveEmbeddedServer = useAppStore((s) => s.saveEmbeddedServer);
  const start = useAppStore((s) => s.startEmbeddedServer);
  const stop = useAppStore((s) => s.stopEmbeddedServer);
  return useCallback(
    async (id: string, port: number) => {
      const server = servers.find((item) => item.id === id);
      if (!server) return;
      // Without the host: the backend keeps the stored one.
      const { host: _stored, ...rest } = server;
      const service = { kind: "fileServer", id } as const;
      await moveServicePort({
        name: server.name,
        from: server.port,
        to: port,
        save: (next) => saveEmbeddedServer({ ...rest, port: next }),
        start: () => start(id),
        active: () =>
          isServiceActive(
            serverServiceState(useAppStore.getState().embeddedServerStates[id]?.status)
          ),
        stop: () => told("stop", server.name, stop(id), service),
      });
    },
    [servers, saveEmbeddedServer, start, stop]
  );
}

type ModelOf = (id: string) => Pick<ServiceModel, "name" | "counters">;

/** What the rows of the file servers do, and their delete dialog. */
export function useFileServerActions(
  modelOf: ModelOf,
  requestLifecycle: ServiceLifecycleConfirm["request"],
  /** Runs once a bulk delete starts (#9698): the list clears its selection. */
  onBulkDeleted?: () => void
) {
  const servers = useAppStore((s) => s.embeddedServers);
  const states = useAppStore((s) => s.embeddedServerStates);
  const saveEmbeddedServer = useAppStore((s) => s.saveEmbeddedServer);
  const deleteEmbeddedServer = useAppStore((s) => s.deleteEmbeddedServer);
  const deleteEmbeddedServers = useAppStore((s) => s.deleteEmbeddedServers);
  const start = useAppStore((s) => s.startEmbeddedServer);
  const stopEmbeddedServer = useAppStore((s) => s.stopEmbeddedServer);
  const restartEmbeddedServer = useAppStore((s) => s.restartEmbeddedServer);
  const openServerEditorTab = useAppStore((s) => s.openServerEditorTab);
  // Its editor, on Settings or on Activity (#6028, slice 9), as the palette opens it.
  const edit = useCallback(
    (id: string, field?: EditorField) => openServiceEditor("fileServer", id, "settings", field),
    []
  );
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
  // again": the one delete flow (#7909). A bulk delete (#9698) always asks,
  // once, and one Undo brings them all back.
  const nameOf = useCallback(
    (id: string) => servers.find((server) => server.id === id)?.name ?? "",
    [servers]
  );
  const deletion = useUndoableDelete<readonly string[]>({
    entity: "fileServer",
    describe: (ids) => {
      if (ids.length > 1) {
        return serviceBulkDeleteDescription(
          "fileServer",
          ids.map((id) => ({
            name: nameOf(id),
            running: isServiceActive(serverServiceState(states[id]?.status)),
          })),
          [t("service.delete.folder")]
        );
      }
      const [id] = ids;
      const state = serverServiceState(states[id]?.status);
      const open = states[id]?.stats.activeConnections ?? 0;
      return {
        name: nameOf(id),
        details: [serviceDeleteEffect(state, open), t("service.delete.folder")],
        alwaysAsk: isServiceActive(state),
      };
    },
    // The store shows the Undo toast; a failure is reported here.
    removal: {
      removeWithUndo: async (ids) => {
        if (ids.length > 1) {
          return deleteEmbeddedServers(ids).catch((err: unknown) => {
            toast.failure({ title: deleteFailedManyTitle("fileServer", ids.length), reason: err });
          });
        }
        const name = nameOf(ids[0]);
        return deleteEmbeddedServer(ids[0]).catch((err: unknown) => {
          toast.failure({ title: deleteFailedTitle("fileServer", name), reason: err });
        });
      },
    },
    onDeleted: (ids) => {
      if (ids.length > 1) onBulkDeleted?.();
    },
  });
  const request = deletion.request;
  const remove = useCallback((id: string, focus?: DeleteFocus) => request([id], focus), [request]);
  const removeMany = useCallback(
    (ids: readonly string[], focus?: DeleteFocus) => {
      if (ids.length > 0) request(ids, focus);
    },
    [request]
  );

  return {
    start,
    stop,
    restart,
    edit,
    activity,
    duplicate,
    usePort,
    remove,
    removeMany,
    deleteDialog: deletion.dialog,
  };
}
