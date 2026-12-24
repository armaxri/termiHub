import { useAppStore } from "@/store/appStore";
import { newServiceGroups } from "@/components/ServicesSidebar/newServiceEntries";
import { openServiceEditor } from "@/components/ServiceEditor/openServiceEditor";
import { copyServiceAddress } from "@/components/ServiceListItem/copyServiceAddress";
import type { ServiceModel } from "@/utils/serviceModel";
import { serviceKindIcon } from "@/utils/serviceKindIcons";
import { fireAndForget } from "@/utils/frontendLog";
import { toast } from "@/components/ui";
import { tf, type MessageId } from "@/i18n/catalog";
import type { PaletteEntry } from "./paletteEntry";

/** Start a service from the palette. A failure is said, and stays on its row. */
function startService({ kind, id, name }: ServiceModel): Promise<void> {
  const store = useAppStore.getState();
  const start = kind === "tunnel" ? store.startTunnel(id) : store.startEmbeddedServer(id);
  return start.catch(
    (err: unknown) => void toast.failure({ title: `Couldn't start ${name}`, reason: err })
  );
}

/** Stop a service from the palette, whose entry names what is open. */
function stopService({ kind, id, name }: ServiceModel): Promise<void> {
  const store = useAppStore.getState();
  const stop = kind === "tunnel" ? store.stopTunnel(id) : store.stopEmbeddedServer(id);
  return stop.catch(
    (err: unknown) => void toast.failure({ title: `Couldn't stop ${name}`, reason: err })
  );
}

/** What a service's palette entry does, as the verb of its key. */
type ServiceVerb = "start" | "retry" | "stop" | "copy-address" | "activity" | "edit";

/** A service's run entry (Start, Retry or Stop), or none when it can do neither. */
function runEntry(
  model: ServiceModel,
  can: (id: string) => boolean
): [ServiceVerb, string, () => void] | null {
  const name = model.name;
  if (can("start")) {
    return ["start", tf("service.palette.start", { name }), () => void startService(model)];
  }
  if (can("retry")) {
    return ["retry", tf("service.palette.retry", { name }), () => void startService(model)];
  }
  if (can("stop") || can("stopWaiting")) {
    const open = model.counters?.active ?? 0;
    const label =
      open > 0
        ? tf("service.palette.stop.open", { name, count: String(open) })
        : tf("service.palette.stop", { name });
    return ["stop", label, () => void stopService(model)];
  }
  return null;
}

/**
 * A service's entries, each with its kind's glyph (#8419): its run action
 * (Start, Retry or Stop), Copy address while it runs, Activity and Edit, the
 * actions its row's menu offers, so typing its name finds them.
 */
function serviceModelEntries(model: ServiceModel): PaletteEntry[] {
  const can = (id: string) => model.actions.some((action) => action.id === id);
  const icon = serviceKindIcon(model.type);
  const entry = (verb: ServiceVerb, label: string, run: () => void): PaletteEntry => ({
    kind: "command",
    key: `command:${verb}-service-${model.id}`,
    label,
    accelerator: null,
    available: true,
    aliases: [label, model.technical, model.what],
    icon,
    service: true,
    run,
  });
  const named = (id: MessageId) => tf(id, { name: model.name });
  const entries: PaletteEntry[] = [];
  const run = runEntry(model, can);
  if (run) entries.push(entry(...run));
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
function newServiceEntries(): PaletteEntry[] {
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
export function serviceEntries(serviceModels: ServiceModel[]): PaletteEntry[] {
  return [...serviceModels.flatMap(serviceModelEntries), ...newServiceEntries()];
}
