import { createElement, useCallback } from "react";
import { ActionIcon } from "@/components/ServiceListItem";
import type { BulkRunItem } from "@/components/Sidebar/BulkRowMenuItems";
import { bulkRunAction, bulkRunItem, type BulkLeftCause } from "@/components/Sidebar/bulkRunItems";
import { toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { ServiceLifecycle, ServiceLifecycleConfirm } from "@/hooks/useServiceLifecycleConfirm";
import { startService } from "@/hooks/useServiceNextStep";
import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { serviceItemKey } from "@/store/savedRows";
import type { ServiceKind, ServiceModel } from "@/utils/serviceModel";
import type { ServiceEntry } from "@/utils/serviceRows";
import { canStop, stopAllServices } from "./useServicesStopAll";

/** Whether `model` can start now: it is stopped or failed. */
const canStart = ({ actions }: ServiceModel) =>
  actions.some(({ id }) => id === "start" || id === "retry");
/** Whether `model` can restart now: it runs. */
const canRestart = ({ actions }: ServiceModel) => actions.some(({ id }) => id === "restart");

/**
 * Why `model` is left out, when it is not simply in that state already
 * (#9969): an unlinked tunnel needs its SSH connection chosen before it can
 * start; one that stops is stopping.
 */
const whyNot =
  (start: boolean) =>
  ({ state }: ServiceModel): BulkLeftCause | null =>
    state === "stopping"
      ? "stopping"
      : start && state === "needsConnection"
        ? "chooseConnection"
        : null;

/** What {@link useServiceBulkRuns} needs. */
export interface ServiceBulkRunSources {
  /** Every service of the list, for the models of the selection. */
  entries: readonly ServiceEntry[];
  /** The ids (`<kind>:<id>`) a row's action acts on: its selection, or itself. */
  targetsFor: (key: string) => readonly string[];
  lifecycle: Pick<ServiceLifecycleConfirm, "requestStopAll">;
}

/**
 * Start / Stop / Restart N of a multi-selection (#9818): the run items of its
 * row menu, and what Space on one of its rows does. Start N starts each one as
 * its row's Start does, each failure told on its row; Stop N and Restart N ask
 * once, as Stop all does (#7875), limited to the selection.
 */
export function useServiceBulkRuns({ entries, targetsFor, lifecycle }: ServiceBulkRunSources) {
  const stopTunnel = useAppStore((s) => s.stopTunnel);
  const stopEmbeddedServer = useAppStore((s) => s.stopEmbeddedServer);
  const reconnectTunnel = useAppStore((s) => s.reconnectTunnel);
  const restartEmbeddedServer = useAppStore((s) => s.restartEmbeddedServer);
  const { requestStopAll } = lifecycle;

  /** The models of the selection the row of `key` is in. */
  const modelsOf = useCallback(
    (key: string): ServiceModel[] => {
      const keys = new Set(targetsFor(key));
      return entries
        .map(({ model }) => model)
        .filter((model) => keys.has(serviceItemKey(model.kind, model.id)));
    },
    [entries, targetsFor]
  );

  const start = useCallback((models: readonly ServiceModel[]) => {
    // Each start tells its own failure on its row and in a toast (#6248).
    for (const model of models) {
      void withLoggedFallback(
        Promise.resolve(startService(model)),
        undefined,
        "services_bulk",
        `start of ${model.kind} ${model.id} failed; its row and toast tell it`,
        "debug"
      );
    }
  }, []);

  const lifecycleMany = useCallback(
    (kind: ServiceLifecycle, models: readonly ServiceModel[]) => {
      const act = (model: ServiceModel) =>
        kind === "stop"
          ? model.kind === "tunnel"
            ? stopTunnel(model.id)
            : stopEmbeddedServer(model.id)
          : model.kind === "tunnel"
            ? reconnectTunnel(model.id)
            : restartEmbeddedServer(model.id);

      return requestStopAll(
        stopAllServices(entries, models),
        () =>
          Promise.all(models.map(act)).then(
            () => undefined,
            (err: unknown) =>
              void toast.failure({
                title:
                  kind === "stop" ? t("service.stopAll.failed") : t("service.restartMany.failed"),
                reason: err,
              })
          ),
        { kind, confirmLabel: bulkRunAction(kind, models.length) }
      );
    },
    [
      entries,
      requestStopAll,
      stopTunnel,
      stopEmbeddedServer,
      reconnectTunnel,
      restartEmbeddedServer,
    ]
  );

  /** The run items of the bulk menu of the row of `kind`/`id`. */
  const runItemsOf = useCallback(
    (kind: ServiceKind, id: string): BulkRunItem[] => {
      const models = modelsOf(serviceItemKey(kind, id));
      const icon = (action: "start" | "stop" | "restart") =>
        createElement(ActionIcon, { id: action, size: ICON_SIZE.sm });
      return [
        bulkRunItem({
          id: "start",
          items: models,
          acts: canStart,
          whyNot: whyNot(true),
          icon: icon("start"),
          run: start,
          noneReason: t("service.bulk.noneStopped"),
        }),
        bulkRunItem({
          id: "stop",
          items: models,
          acts: canStop,
          whyNot: whyNot(false),
          icon: icon("stop"),
          run: (acting) => void lifecycleMany("stop", acting),
          noneReason: t("service.bulk.noneRunning"),
        }),
        bulkRunItem({
          id: "restart",
          items: models,
          acts: canRestart,
          whyNot: whyNot(false),
          icon: icon("restart"),
          run: (acting) => void lifecycleMany("restart", acting),
          noneReason: t("service.bulk.noneRunning"),
        }),
      ];
    },
    [modelsOf, start, lifecycleMany]
  );

  /**
   * Space on a row of a multi-selection (#9818), as Enter connects a
   * Connections selection: start what is stopped, else stop what runs.
   * Whether there was anything to run.
   */
  const runSelection = useCallback(
    (kind: ServiceKind, id: string): boolean => {
      const models = modelsOf(serviceItemKey(kind, id));
      const startable = models.filter(canStart);
      if (startable.length > 0) {
        start(startable);
        return true;
      }
      const stoppable = models.filter(canStop);
      if (stoppable.length === 0) return false;
      void lifecycleMany("stop", stoppable);
      return true;
    },
    [modelsOf, start, lifecycleMany]
  );

  return { runItemsOf, runSelection };
}
