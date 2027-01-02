import { useAppStore } from "@/store/appStore";
import { newServiceGroups } from "@/components/ServicesSidebar/newServiceEntries";
import { openServiceEditor } from "@/components/ServiceEditor/openServiceEditor";
import { copyServiceAddress } from "@/components/ServiceListItem/copyServiceAddress";
import {
  serviceLeadStep,
  serviceRunControl,
  type ServiceActionId,
  type ServiceModel,
  type ServiceNextStep,
} from "@/utils/serviceModel";
import { standaloneServiceName, type ServiceEntry } from "@/utils/serviceRows";
import { serviceGlyph } from "@/utils/serviceKindIcons";
import { fireAndForget } from "@/utils/frontendLog";
import { startService, told } from "@/hooks/useServiceNextStep";
import { withLoggedFallback } from "@/utils/loggedFallback";
import { t, tf, type MessageId } from "@/i18n/catalog";
import type { PaletteEntry } from "./paletteEntry";

/** Settle a run change whose failure was told already, logging it. */
async function settleTold(work: Promise<void>, what: string): Promise<void> {
  await withLoggedFallback(work, undefined, "palette", what, "debug");
}

/**
 * Start a service from the palette, as its row's Start does (#9820): its
 * failure is told once, and stays on its row.
 */
function startPaletteService(model: ServiceModel): Promise<void> {
  return settleTold(startService(model), `start ${model.kind} ${model.id} from the palette`);
}

/** Restart a service from the palette, to apply its saved changes (#6774). */
function restartService({ kind, id, name }: ServiceModel): Promise<void> {
  const store = useAppStore.getState();
  const restart =
    kind === "tunnel"
      ? store.reconnectTunnel(id)
      : told("restart", name, store.restartEmbeddedServer(id), { kind, id });
  return settleTold(restart, `restart ${kind} ${id} from the palette`);
}

/** Stop a service from the palette, whose entry names what is open. */
function stopService({ kind, id, name }: ServiceModel): Promise<void> {
  const store = useAppStore.getState();
  // A tunnel's stop tells its own failure; a file server's is told here.
  const stop =
    kind === "tunnel" ? store.stopTunnel(id) : told("stop", name, store.stopEmbeddedServer(id));
  return settleTold(stop, `stop ${kind} ${id} from the palette`);
}

/** What a service's palette entry does, as the verb of its key. */
type ServiceVerb =
  | "start"
  | "retry"
  | "stop"
  | "restart"
  | "fix"
  | "copy-address"
  | "activity"
  | "edit";

/** Take a next step of a service, as its row does (`useServiceStepRunner`). */
export type PaletteServiceStep = (model: ServiceModel, step: ServiceNextStep) => unknown;

/**
 * One entry: its verb, what its row's end says it does ("Start"), the phrase a
 * search finds it by ("Start service: Shop", #8737) and what it does.
 */
type RunEntry = [ServiceVerb, string, string, () => void];

/** A run action's entry (Start, Retry, Stop or Restart), or none for another. */
function actionEntry(model: ServiceModel, id: ServiceActionId): RunEntry | null {
  const name = model.name;
  switch (id) {
    case "start":
      return [
        "start",
        t("service.palette.does.start"),
        tf("service.palette.start", { name }),
        () => void startPaletteService(model),
      ];
    case "retry":
      return [
        "retry",
        t("service.palette.does.retry"),
        tf("service.palette.retry", { name }),
        () => void startPaletteService(model),
      ];
    case "restart":
      return [
        "restart",
        t("service.palette.does.restart"),
        tf("service.palette.restart", { name }),
        () => void restartService(model),
      ];
    case "stop":
    case "stopWaiting": {
      const open = model.counters?.active ?? 0;
      const count = String(open);
      return open > 0
        ? [
            "stop",
            tf("service.palette.does.stop.open", { count }),
            tf("service.palette.stop.open", { name, count }),
            () => void stopService(model),
          ]
        : [
            "stop",
            t("service.palette.does.stop"),
            tf("service.palette.stop", { name }),
            () => void stopService(model),
          ];
    }
    default:
      return null;
  }
}

/**
 * A service's run entries (#8500): its row's run control, the hover action and
 * Space (`serviceRunControl`): the step that clears its reason ("Use 8081:
 * Docs", "Edit connection: Shop database"), else Start, Stop, Retry or Restart.
 * Retry only where its row offers it. The step its row lists first while it
 * runs but fails, and Stop while Restart is the run control, follow.
 */
function runEntries(model: ServiceModel, takeStep: PaletteServiceStep): RunEntry[] {
  const stepEntry = (step: ServiceNextStep): RunEntry => [
    "fix",
    step.label,
    tf("service.palette.step", { step: step.label, name: model.name }),
    // As its row takes it: a failure was already told (`told`).
    () => fireAndForget(Promise.resolve(takeStep(model, step)), `${step.id} service ${model.id}`),
  ];
  const control = serviceRunControl(model);
  const entries: RunEntry[] = [];
  if (control?.step) entries.push(stepEntry(control.step));
  const run = control?.action && actionEntry(model, control.action.id);
  if (run) entries.push(run);
  const lead = serviceLeadStep(model);
  if (lead && lead !== control?.step) entries.push(stepEntry(lead));
  if (control?.action?.id === "restart") {
    const stop = model.actions.find((a) => a.id === "stop" || a.id === "stopWaiting");
    const entry = stop && actionEntry(model, stop.id);
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * A service's entries, each with the glyph its row draws (#8419, #8500): its
 * run control, Copy address while it runs, Activity and Edit, the actions its
 * row's menu offers. Typing its name, or what kind it is ("tunnel", "file
 * server"), finds them, as the sidebar's search does. Each leads with the
 * service's name and says its action at the end; the empty list shows only
 * the first, its run control (#8737).
 */
function serviceModelEntries(
  { model: own, texts }: ServiceEntry,
  parent: ServiceModel | undefined,
  takeStep: PaletteServiceStep
): PaletteEntry[] {
  const model = { ...own, name: standaloneServiceName(own, parent) };
  const can = (id: string) => model.actions.some((action) => action.id === id);
  const icon = serviceGlyph({ type: model.type, hop: parent !== undefined });
  const words = texts.filter((text): text is string => !!text);
  const entry = (
    verb: ServiceVerb,
    does: string,
    phrase: string,
    run: () => void
  ): PaletteEntry => ({
    kind: "command",
    key: `command:${verb}-service-${model.id}`,
    label: model.name,
    does,
    subject: `service:${model.id}`,
    searchText: phrase,
    accelerator: null,
    available: true,
    aliases: [model.technical, model.what, ...words],
    icon,
    service: true,
    run,
  });
  /** A menu action's entry: its short verb, and its phrase with the name. */
  const menu = (verb: ServiceVerb, does: MessageId, phrase: MessageId, run: () => void) =>
    entry(verb, t(does), tf(phrase, { name: model.name }), run);
  const entries: PaletteEntry[] = runEntries(model, takeStep).map((run) => entry(...run));
  if (model.state === "running" && can("copyAddress") && model.address?.copy) {
    const address = model.address;
    entries.push(
      menu("copy-address", "service.palette.does.copyAddress", "service.palette.copyAddress", () =>
        fireAndForget(copyServiceAddress(address), `copy address of ${model.id}`)
      )
    );
  }
  if (can("activity")) {
    entries.push(
      menu("activity", "service.palette.does.activity", "service.palette.activity", () =>
        openServiceEditor(model.kind, model.id, "activity")
      )
    );
  }
  if (can("edit")) {
    entries.push(
      menu("edit", "service.palette.does.edit", "service.palette.edit", () =>
        openServiceEditor(model.kind, model.id, "settings")
      )
    );
  }
  // One row lists it (#10108): Alt+Enter on it lists the others.
  return entries.length > 1 ? entries.map((e) => ({ ...e, moreActions: true })) : entries;
}

/**
 * One entry per kind of service that can be made from here, with the glyph
 * its New menu entry and its rows draw (#8419).
 */
export function newServiceEntries(): PaletteEntry[] {
  return newServiceGroups().flatMap((group) =>
    group.entries.map((entry): PaletteEntry => {
      const label = tf("service.palette.new", {
        what: entry.label,
        technical: entry.technical,
      });
      return {
        kind: "command",
        key: `command:new-service-${entry.id}`,
        label,
        accelerator: null,
        available: true,
        // Its kind's words first: a search for "tunnel" ranks every new tunnel
        // above "Stop all services", which finds it by "Stop all tunnels" (#8419).
        aliases: [...entry.words, label, entry.example ?? ""],
        icon: entry.icon,
        service: true,
        run: entry.open,
      };
    })
  );
}

/** The service a palette row acts on, and the row whose others to list. */
export interface ServiceActionsOf {
  subject: string;
  /** The row Alt+Enter was pressed on: Enter runs it, so it is not listed again. */
  except: string;
}

/**
 * The "Service actions" picker (#10108): one service's actions but the one
 * its row runs, opened by Alt+Enter on that row. Each has no second action.
 */
export function serviceActionEntries(
  services: readonly ServiceEntry[],
  takeStep: PaletteServiceStep,
  of: ServiceActionsOf | null
): PaletteEntry[] {
  if (!of) return [];
  return serviceEntries(services, takeStep).flatMap((entry) =>
    entry.kind === "command" && entry.subject === of.subject && entry.key !== of.except
      ? [{ ...entry, moreActions: false }]
      : []
  );
}

/**
 * The palette's "Services" part (#6676): each service's actions, then make a
 * new one. "Stop all services" follows them (`usePaletteEntries`).
 */
export function serviceEntries(
  services: readonly ServiceEntry[],
  takeStep: PaletteServiceStep
): PaletteEntry[] {
  const byId = new Map(services.map(({ model }) => [model.id, model]));
  return [
    ...services.flatMap((service) =>
      serviceModelEntries(
        service,
        service.parentId === undefined ? undefined : byId.get(service.parentId),
        takeStep
      )
    ),
    ...newServiceEntries(),
  ];
}
