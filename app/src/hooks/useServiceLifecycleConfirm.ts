import { createElement, useCallback, useState, type ReactNode } from "react";
import { t, tf, type MessageId } from "@/i18n/catalog";
import type { ServiceModel, ServiceWhere } from "@/utils/serviceModel";

/** What a stop and a restart have in common: what is open now is dropped. */
export type ServiceLifecycle = "stop" | "restart";

/** A service Stop all stops: its name, who is connected, and where it runs. */
export type StopAllService = Pick<ServiceModel, "name"> & {
  counters?: Pick<NonNullable<ServiceModel["counters"]>, "active">;
  where?: Pick<ServiceWhere, "label" | "agentId" | "name">;
};

/** How many lines the Stop all list shows at most, the "and N more" line included. */
export const STOP_ALL_LIST_CAP = 6;

/** What the Stop all confirm says (#7875). */
export interface StopAllText {
  /** "Stop 9 running services?" */
  title: string;
  /** How many are in use, or that nobody is connected. */
  lead: string;
  /** One line per service in use, capped. */
  items: string[];
  /** How many in-use services the cap left out. */
  more: number;
  /** "and N more", when `more > 0`. */
  moreText: string;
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

/** One line of the Stop all list: name, its agent if any, and how many are connected. */
function stopAllItem(service: StopAllService): string {
  const count = String(active(service));
  const where = service.where;
  return where?.agentId
    ? tf("service.confirm.inUse.itemOnAgent", {
        name: service.name,
        agent: where.name ?? where.label,
        count,
      })
    : tf("service.confirm.inUse.item", { name: service.name, count });
}

/**
 * The Stop all confirm's words (#7875): the count in the title, then the
 * services in use, one per line and at most {@link STOP_ALL_LIST_CAP} lines.
 */
export function stopAllText(services: readonly StopAllService[]): StopAllText {
  const inUse = services.filter((service) => active(service) > 0);
  const title =
    services.length === 1
      ? tf("service.confirm.stop.title", { name: services[0].name })
      : tf("service.confirm.stopAll.title", { count: String(services.length) });
  const lead =
    inUse.length === 0
      ? t("service.confirm.stopAll.idle")
      : inUse.length === 1
        ? t("service.confirm.stopAll.inUse.one")
        : tf("service.confirm.stopAll.inUse", { count: String(inUse.length) });
  const shown = inUse.length > STOP_ALL_LIST_CAP ? inUse.slice(0, STOP_ALL_LIST_CAP - 1) : inUse;
  const more = inUse.length - shown.length;
  return {
    title,
    lead,
    items: shown.map(stopAllItem),
    more,
    moreText: more > 0 ? tf("service.confirm.stopAll.more", { count: String(more) }) : "",
  };
}

/**
 * Whether Stop all asks first (#7875): always when two or more run, for one
 * only when someone is connected to it, as a single Stop does.
 */
export function stopAllAsks(services: readonly StopAllService[]): boolean {
  return services.length >= 2 || services.some((service) => active(service) > 0);
}

/** The Stop all body: the lead line, then the in-use services as a list. */
function stopAllMessage(text: StopAllText): ReactNode {
  const lines = text.more > 0 ? [...text.items, text.moreText] : text.items;
  return createElement(
    "div",
    { className: "ui-confirm__body" },
    createElement("p", null, text.lead),
    lines.length > 0 &&
      createElement(
        "ul",
        { className: "ui-confirm__list", "data-testid": "confirm-service-lifecycle-list" },
        lines.map((line, i) =>
          createElement(
            "li",
            {
              key: i,
              className:
                i === text.items.length ? "ui-confirm__list-more" : "ui-confirm__list-item",
            },
            line
          )
        )
      )
  );
}

const TITLE: Record<ServiceLifecycle, MessageId> = {
  stop: "service.confirm.stop.title",
  restart: "service.confirm.restart.title",
};
const LABEL: Record<ServiceLifecycle, MessageId> = {
  stop: "service.action.stop",
  restart: "service.action.restart",
};

export interface ServiceLifecycleConfirm {
  /** Stop or restart a service: at once, or after asking. */
  request: (
    kind: ServiceLifecycle,
    model: Pick<ServiceModel, "name" | "counters">,
    run: () => void | Promise<void>
  ) => void | Promise<void>;
  /** Stop every service that runs: at once, or after asking (#7875). */
  requestStopAll: (
    services: readonly StopAllService[],
    run: () => void | Promise<void>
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

  const requestStopAll = useCallback<ServiceLifecycleConfirm["requestStopAll"]>((services, run) => {
    if (!stopAllAsks(services)) return run();
    const text = stopAllText(services);
    setPending({
      title: text.title,
      message: stopAllMessage(text),
      confirmLabel: t("service.stopAll"),
      run,
    });
  }, []);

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
