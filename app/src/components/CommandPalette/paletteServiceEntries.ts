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
import type { ServiceEntry } from "@/utils/serviceRows";
import { serviceGlyph } from "@/utils/serviceKindIcons";
import { fireAndForget } from "@/utils/frontendLog";
import { toast } from "@/components/ui";
import { t, tf, type MessageId } from "@/i18n/catalog";
import type { PaletteEntry } from "./paletteEntry";
import { quoteName } from "@/utils/joinWords";

/** Start a service from the palette. A failure is said, and stays on its row. */
function startService({ kind, id, name }: ServiceModel): Promise<void> {
  const store = useAppStore.getState();
  const start = kind === "tunnel" ? store.startTunnel(id) : store.startEmbeddedServer(id);
  return start.catch(
    (err: unknown) =>
      void toast.failure({ title: `Couldn't start ${quoteName(name)}`, reason: err })
  );
}

/** Restart a service from the palette, to apply its saved changes (#6774). */
function restartService({ kind, id, name }: ServiceModel): Promise<void> {
  const store = useAppStore.getState();
  const restart = kind === "tunnel" ? store.reconnectTunnel(id) : store.restartEmbeddedServer(id);
  return restart.catch(
    (err: unknown) =>
      void toast.failure({ title: `Couldn't restart ${quoteName(name)}`, reason: err })
  );
}

/** Stop a service from the palette, whose entry names what is open. */
function stopService({ kind, id, name }: ServiceModel): Promise<void> {
  const store = useAppStore.getState();
  const stop = kind === "tunnel" ? store.stopTunnel(id) : store.stopEmbeddedServer(id);
  return stop.catch(
    (err: unknown) => void toast.failure({ title: `Couldn't stop ${quoteName(name)}`, reason: err })
  );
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

/** One run entry: its verb, its label and what it does. */
type RunEntry = [ServiceVerb, string, () => void];

/** A run action's entry (Start, Retry, Stop or Restart), or none for another. */
function actionEntry(model: ServiceModel, id: ServiceActionId): RunEntry | null {
  const name = model.name;
  switch (id) {
    case "start":
      return ["start", tf("service.palette.start", { name }), () => void startService(model)];
    case "retry":
      return ["retry", tf("service.palette.retry", { name }), () => void startService(model)];
    case "restart":
      return ["restart", tf("service.palette.restart", { name }), () => void restartService(model)];
    case "stop":
    case "stopWaiting": {
      const open = model.counters?.active ?? 0;
      const label =
        open > 0
          ? tf("service.palette.stop.open", { name, count: String(open) })
          : tf("service.palette.stop", { name });
      return ["stop", label, () => void stopService(model)];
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
 * How the palette names a service: as its row does, and a hop, which its row
 * shows under its parent, after that parent (#8500), as Open connections does.
 */
function paletteName(model: ServiceModel, parent: ServiceModel | undefined): string {
  return parent && model.name === t("service.chain.hopName")
    ? tf("service.palette.hopName", { parent: parent.name })
    : model.name;
}

/**
 * A service's entries, each with the glyph its row draws (#8419, #8500): its
 * run control, Copy address while it runs, Activity and Edit, the actions its
 * row's menu offers. Typing its name, or what kind it is ("tunnel", "file
 * server"), finds them, as the sidebar's search does.
 */
function serviceModelEntries(
  { model: own, texts }: ServiceEntry,
  parent: ServiceModel | undefined,
  takeStep: PaletteServiceStep
): PaletteEntry[] {
  const model = { ...own, name: paletteName(own, parent) };
  const can = (id: string) => model.actions.some((action) => action.id === id);
  const icon = serviceGlyph({ type: model.type, hop: parent !== undefined });
  const words = texts.filter((text): text is string => !!text);
  const entry = (verb: ServiceVerb, label: string, run: () => void): PaletteEntry => ({
    kind: "command",
    key: `command:${verb}-service-${model.id}`,
    label,
    accelerator: null,
    available: true,
    aliases: [label, model.technical, model.what, ...words],
    icon,
    service: true,
    run,
  });
  const named = (id: MessageId) => tf(id, { name: model.name });
  const entries: PaletteEntry[] = runEntries(model, takeStep).map((run) => entry(...run));
  if (model.state === "running" && can("copyAddress") && model.address?.copy) {
    const address = model.address;
    entries.push(
      entry("copy-address", named("service.palette.copyAddress"), () =>
        fireAndForget(copyServiceAddress(address), `copy address of ${model.id}`)
      )
    );
  }
  if (can("activity")) {
    entries.push(
      entry("activity", named("service.palette.activity"), () =>
        openServiceEditor(model.kind, model.id, "activity")
      )
    );
  }
  if (can("edit")) {
    entries.push(
      entry("edit", named("service.palette.edit"), () =>
        openServiceEditor(model.kind, model.id, "settings")
      )
    );
  }
  return entries;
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
