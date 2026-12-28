import { useCallback, useEffect, useRef } from "react";
import { toast } from "@/components/ui";
import type { ServiceLifecycleConfirm, StopAllService } from "@/hooks/useServiceLifecycleConfirm";
import { t } from "@/i18n/catalog";
import { keepEmbeddedServerRunning } from "@/services/embeddedServerApi";
import { useAppStore } from "@/store/appStore";
import type { ServiceModel } from "@/utils/serviceModel";
import { standaloneServiceNames, type ServiceEntry } from "@/utils/serviceRows";
import { useServicesView } from "./servicesView";

/** Whether `model` can stop now: it runs, starts or waits (#6028, slice 11). */
export const canStop = ({ actions }: ServiceModel): boolean =>
  actions.some(({ id }) => id === "stop" || id === "stopWaiting");

/**
 * `models` as the Stop all confirm lists them (#8789): a hop named after its
 * parent and drawn with the link, as the Quit dialog draws it (#9040). A
 * multi-selection's Stop N / Restart N lists its services the same way (#9818).
 */
export function stopAllServices(
  entries: readonly ServiceEntry[],
  models: readonly ServiceModel[]
): StopAllService[] {
  const standaloneNames = standaloneServiceNames(entries);
  const hops = new Set(entries.flatMap(({ model, parentId }) => (parentId ? [model.id] : [])));
  return models.map((model) => ({
    ...model,
    name: standaloneNames.get(model.id) ?? model.name,
    hop: hops.has(model.id),
  }));
}

/**
 * Stop all of the Services sidebar (#6028, slice 11): what it stops, the stop
 * itself, a Stop all asked for elsewhere, and Keep all running of an offline
 * agent.
 */
export function useServicesStopAll(
  entries: readonly ServiceEntry[],
  models: readonly ServiceModel[],
  lifecycle: ServiceLifecycleConfirm
) {
  const stopTunnel = useAppStore((s) => s.stopTunnel);
  const stopEmbeddedServer = useAppStore((s) => s.stopEmbeddedServer);
  // What Stop all stops: what runs, starts or waits (#6028, slice 11).
  const stoppable = models.filter(canStop);
  // It says how many stop and who it cuts off, and asks whenever two or
  // more run (#6117, #7875).
  const stopAll = (): void | Promise<void> =>
    lifecycle.requestStopAll(stopAllServices(entries, stoppable), () =>
      Promise.all(
        stoppable.map(({ kind, id }) =>
          kind === "tunnel" ? stopTunnel(id) : stopEmbeddedServer(id)
        )
      ).then(
        () => undefined,
        (err: unknown) => void toast.failure({ title: t("service.stopAll.failed"), reason: err })
      )
    );
  // A Stop all asked for elsewhere, e.g. by its shortcut (#6028, slice 6).
  const stopAllRequested = useServicesView((s) => s.stopAllRequested);
  const takeStopAll = useServicesView((s) => s.takeStopAll);
  const stopAllNow = useRef(stopAll);
  stopAllNow.current = stopAll;
  useEffect(() => {
    if (!stopAllRequested) return;
    takeStopAll();
    void stopAllNow.current();
  }, [stopAllRequested, takeStopAll]);
  const keepTunnelRunning = useAppStore((s) => s.keepTunnelRunning);
  /** Take back every stop that an offline agent has not got. */
  const keepAll = useCallback(
    (models: readonly ServiceModel[]) =>
      Promise.all(
        models.map(({ kind, id }) =>
          kind === "tunnel" ? keepTunnelRunning(id) : keepEmbeddedServerRunning(id)
        )
      ).then(
        () => undefined,
        (err: unknown) => void toast.failure({ title: t("service.agent.keepFailed"), reason: err })
      ),
    [keepTunnelRunning]
  );
  return { canStopAll: stoppable.length > 0, stopAll, keepAll };
}
