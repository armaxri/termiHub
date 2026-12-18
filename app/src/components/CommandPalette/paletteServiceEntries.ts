import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { newServiceGroups } from "@/components/ServicesSidebar/newServiceEntries";
import type { ServiceModel } from "@/utils/serviceModel";
import { toast } from "@/components/ui";
import { tf } from "@/i18n/catalog";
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

/** A service's start or stop entry, or none when it can do neither (#6028, slice 6). */
function serviceModelEntries(model: ServiceModel): PaletteEntry[] {
  const can = (id: string) => model.actions.some((action) => action.id === id);
  const entry = (verb: "start" | "stop", label: string, run: () => void): PaletteEntry => ({
    kind: "command",
    key: `command:${verb}-service-${model.id}`,
    label,
    accelerator: null,
    available: true,
    aliases: [label, model.technical, model.what],
    icon: MEANING_ICONS.service,
    service: true,
    run,
  });
  const open = model.counters?.active ?? 0;
  if (can("start") || can("retry")) {
    return [
      entry(
        "start",
        tf("service.palette.start", { name: model.name }),
        () => void startService(model)
      ),
    ];
  }
  if (can("stop") || can("stopWaiting")) {
    const label =
      open > 0
        ? tf("service.palette.stop.open", { name: model.name, count: String(open) })
        : tf("service.palette.stop", { name: model.name });
    return [entry("stop", label, () => void stopService(model))];
  }
  return [];
}

/** One entry per kind of service that can be made from here. */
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
        aliases: [label, entry.example ?? "", ...entry.words],
        service: true,
        run: entry.open,
      };
    })
  );
}

/**
 * The palette's "Services" part (#6676): start and stop each service, then
 * make a new one.
 */
export function serviceEntries(serviceModels: ServiceModel[]): PaletteEntry[] {
  return [...serviceModels.flatMap(serviceModelEntries), ...newServiceEntries()];
}
