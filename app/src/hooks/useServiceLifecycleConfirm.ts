import { createElement, useCallback, useState, type ReactNode } from "react";
import { t, tf, type MessageId } from "@/i18n/catalog";
import type { ServiceModel, ServiceWhere } from "@/utils/serviceModel";
import type { WindowCloseService } from "@/types/window";
import { QuitServiceRows } from "@/components/Terminal/QuitServiceRows";

/** What a stop and a restart have in common: what is open now is dropped. */
export type ServiceLifecycle = "stop" | "restart";

/**
 * A service Stop all stops: its name, who is connected, where it runs, and
 * whether it runs yet or still waits or starts (#8789). Name a hop with
 * `standaloneServiceName`, so it reads as in the Quit dialog.
 */
export type StopAllService = Pick<ServiceModel, "name"> & {
  /** Its model's id: its row draws what its model says (#9040). */
  id?: string;
  /** Its kind, for its row's glyph. */
  type?: ServiceModel["type"];
  /** A chained hop: its row draws the link, as in the Quit dialog. */
  hop?: boolean;
  state?: ServiceModel["state"];
  counters?: Pick<NonNullable<ServiceModel["counters"]>, "active">;
  where?: Pick<ServiceWhere, "label" | "agentId" | "name">;
};

/**
 * How many lines a stop-sessions list shows at most, the "and N more" line
 * included (agent update). Stop all lists every service in use instead
 * (#8789): its list scrolls, since it has no Undo.
 */
export const STOP_ALL_LIST_CAP = 6;

/** What the Stop all confirm says (#7875). */
export interface StopAllText {
  /** "Stop 9 running services?", or "Stop 10 services?" when one still waits. */
  title: string;
  /** How many are in use, or that nobody is connected. */
  lead: string;
  /**
   * Every service in use (#8789), each drawn in the row the Quit dialog draws
   * for it (#9040).
   */
  rows: WindowCloseService[];
}

interface Pending {
  title: string;
  message: ReactNode;
  confirmLabel: string;
  run: () => void | Promise<void>;
}

const active = (service: StopAllService): number => service.counters?.active ?? 0;

/** Who one stop or restart cuts off (#6117). */
export function cutOffText(kind: ServiceLifecycle, open: number): string {
  return open === 1
    ? t(`service.confirm.inUse.${kind}.one`)
    : tf(`service.confirm.inUse.${kind}`, { count: String(open) });
}

const TITLE: Record<ServiceLifecycle, MessageId> = {
  stop: "service.confirm.stop.title",
  restart: "service.confirm.restart.title",
};

/** The words of a confirm for several services: Stop all's, or a selection's restart (#9818). */
const MANY_WORDS: Record<
  ServiceLifecycle,
  { title: MessageId; titleMixed: MessageId; inUseOne: MessageId; inUse: MessageId }
> = {
  stop: {
    title: "service.confirm.stopAll.title",
    titleMixed: "service.confirm.stopAll.titleMixed",
    inUseOne: "service.confirm.stopAll.inUse.one",
    inUse: "service.confirm.stopAll.inUse",
  },
  restart: {
    title: "service.confirm.restartAll.title",
    titleMixed: "service.confirm.restartAll.title",
    inUseOne: "service.confirm.restartAll.inUse.one",
    inUse: "service.confirm.restartAll.inUse",
  },
};

/** A service in use, as the Quit dialog's row takes it (#9040). */
function stopAllRow(service: StopAllService): WindowCloseService {
  const where = service.where;
  return {
    key: service.id ?? service.name,
    name: service.name,
    ...(service.type ? { type: service.type } : {}),
    ...(service.hop ? { hop: true } : {}),
    open: active(service),
    ...(where?.agentId ? { agent: where.name ?? where.label } : {}),
  };
}

/**
 * The Stop all confirm's words (#7875): the count in the title, then every
 * service in use, one per line (#8789). The title says "running" only when
 * each of them runs: a waiting or starting one is stopped too, but it does
 * not run yet (#8789).
 */
export function stopAllText(
  services: readonly StopAllService[],
  kind: ServiceLifecycle = "stop"
): StopAllText {
  const inUse = services.filter((service) => active(service) > 0);
  const words = MANY_WORDS[kind];
  const title =
    services.length === 1
      ? tf(TITLE[kind], { name: services[0].name })
      : tf(
          services.every((service) => (service.state ?? "running") === "running")
            ? words.title
            : words.titleMixed,
          { count: String(services.length) }
        );
  const lead =
    inUse.length === 0
      ? t("service.confirm.stopAll.idle")
      : inUse.length === 1
        ? t(words.inUseOne)
        : tf(words.inUse, { count: String(inUse.length) });
  return { title, lead, rows: inUse.map(stopAllRow) };
}

/**
 * Whether Stop all asks first (#7875): always when two or more run, for one
 * only when someone is connected to it, as a single Stop does.
 */
export function stopAllAsks(services: readonly StopAllService[]): boolean {
  return services.length >= 2 || services.some((service) => active(service) > 0);
}

/**
 * The Stop all body: the lead line, then every in-use service in the row the
 * Quit dialog draws for it (#9040), in a list that scrolls inside the dialog
 * when it is long (#8789).
 */
function stopAllMessage(text: StopAllText): ReactNode {
  return createElement(
    "div",
    { className: "ui-confirm__body" },
    createElement("p", null, text.lead),
    text.rows.length > 0 &&
      createElement(
        "div",
        {
          className: "ui-confirm__rows ui-confirm__list--scroll",
          "data-testid": "confirm-service-lifecycle-list",
        },
        createElement(QuitServiceRows, {
          services: text.rows,
          testIdPrefix: "confirm-service-lifecycle-service",
        })
      )
  );
}

const LABEL: Record<ServiceLifecycle, MessageId> = {
  stop: "service.action.stop",
  restart: "service.action.restart",
};

/** How a confirm for several services reads, other than Stop all's (#9818). */
export interface StopManyOptions {
  /** Stop (the default) or restart them. */
  kind?: ServiceLifecycle;
  /** The confirm button's words, "Stop all services" by default. */
  confirmLabel?: string;
}

export interface ServiceLifecycleConfirm {
  /** Stop or restart a service: at once, or after asking. */
  request: (
    kind: ServiceLifecycle,
    model: Pick<ServiceModel, "name" | "counters">,
    run: () => void | Promise<void>
  ) => void | Promise<void>;
  /**
   * Stop every service that runs: at once, or after asking (#7875). A
   * multi-selection's Stop N / Restart N asks the same way (#9818), with its
   * own `kind` and confirm label.
   */
  requestStopAll: (
    services: readonly StopAllService[],
    run: () => void | Promise<void>,
    options?: StopManyOptions
  ) => void | Promise<void>;
  /** Spread onto the `ConfirmDialog`. */
  dialogProps: {
    open: boolean;
    title: string;
    message: ReactNode;
    confirmLabel: string;
    onConfirm: () => void | Promise<void>;
    onCancel: () => void;
  };
}

/**
 * Ask before a stop or a restart only when someone is connected right now
 * (#6068), as for quitting: one rule for tunnels and file servers. Stop all
 * asks whenever two or more run, since it has no Undo (#7875).
 */
export function useServiceLifecycleConfirm(): ServiceLifecycleConfirm {
  const [pending, setPending] = useState<Pending | null>(null);

  const request = useCallback<ServiceLifecycleConfirm["request"]>((kind, model, run) => {
    const open = model.counters?.active ?? 0;
    if (open === 0) return run();
    setPending({
      title: tf(TITLE[kind], { name: model.name }),
      message: cutOffText(kind, open),
      confirmLabel: t(LABEL[kind]),
      run,
    });
  }, []);

  const requestStopAll = useCallback<ServiceLifecycleConfirm["requestStopAll"]>(
    (services, run, options = {}) => {
      if (!stopAllAsks(services)) return run();
      const text = stopAllText(services, options.kind);
      setPending({
        title: text.title,
        message: stopAllMessage(text),
        confirmLabel: options.confirmLabel ?? t("service.stopAll"),
        run,
      });
    },
    []
  );

  const onConfirm = useCallback(() => {
    setPending(null);
    return pending?.run();
  }, [pending]);
  const onCancel = useCallback(() => setPending(null), []);

  return {
    request,
    requestStopAll,
    dialogProps: {
      open: pending !== null,
      title: pending?.title ?? "",
      message: pending?.message ?? "",
      confirmLabel: pending?.confirmLabel ?? "",
      onConfirm,
      onCancel,
    },
  };
}
