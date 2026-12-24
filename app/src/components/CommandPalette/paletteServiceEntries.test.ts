import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ServiceActionId, ServiceModel } from "@/utils/serviceModel";
import { SERVICE_KIND_ICONS } from "@/utils/serviceKindIcons";
import { searchSections } from "./paletteRanking";
import type { PaletteEntry } from "./paletteEntry";

const openServiceEditor = vi.fn();
vi.mock("@/components/ServiceEditor/openServiceEditor", () => ({
  openServiceEditor: (...args: unknown[]) => openServiceEditor(...args),
}));
const copyServiceAddress = vi.fn(() => Promise.resolve());
vi.mock("@/components/ServiceListItem/copyServiceAddress", () => ({
  copyServiceAddress: (...args: unknown[]) => copyServiceAddress(...(args as [])),
}));

import { serviceEntries } from "./paletteServiceEntries";

function model(
  id: string,
  actions: ServiceActionId[],
  extra: Partial<ServiceModel> & { active?: number } = {}
): ServiceModel {
  const { active, ...rest } = extra;
  return {
    id,
    kind: "tunnel",
    type: "local",
    name: `svc-${id}`,
    technical: "Local",
    what: "Forward a port",
    state: "stopped",
    actions: actions.map((action) => ({ id: action, label: action })),
    counters: active === undefined ? undefined : { sent: 0, received: 0, active, total: active },
    ...rest,
  } as unknown as ServiceModel;
}

const ownEntries = (models: ServiceModel[]) =>
  serviceEntries(models).filter(
    (e) => e.key.includes("-service-") && !e.key.includes("new-service")
  );
const labelsOf = (models: ServiceModel[]) => ownEntries(models).map((e) => [e.key, e.label]);
const commandOf = (entry: PaletteEntry) => entry as Extract<PaletteEntry, { kind: "command" }>;

beforeEach(() => {
  openServiceEditor.mockClear();
  copyServiceAddress.mockClear();
});

describe("serviceEntries (#6028, #6676)", () => {
  it("offers start for a stopped service and stop for a running one", () => {
    expect(labelsOf([model("a", ["start"]), model("b", ["stop"], { active: 0 })])).toEqual([
      ["command:start-service-a", "Start service: svc-a"],
      ["command:stop-service-b", "Stop service: svc-b"],
    ]);
  });

  it("names how many are connected on a stop", () => {
    expect(labelsOf([model("c", ["stop"], { active: 2 })])).toEqual([
      ["command:stop-service-c", "Stop service: svc-c (2 connected)"],
    ]);
  });

  it("lists nothing for a service that offers none of its actions", () => {
    expect(labelsOf([model("d", [])])).toEqual([]);
  });

  it("lists every new-service entry under Services", () => {
    const fresh = serviceEntries([]);
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((e) => e.kind === "command" && e.service === true)).toBe(true);
  });
});

describe("each service's actions in the palette (#8419)", () => {
  const running = model("r", ["stop", "copyAddress", "activity", "edit", "duplicate", "delete"], {
    state: "running",
    address: { copy: "localhost:8080", open: false, reach: "This computer" },
  } as Partial<ServiceModel>);

  it("offers its run action, Copy address while it runs, Activity and Edit", () => {
    expect(labelsOf([running])).toEqual([
      ["command:stop-service-r", "Stop service: svc-r"],
      ["command:copy-address-service-r", "Copy service address: svc-r"],
      ["command:activity-service-r", "Show service activity: svc-r"],
      ["command:edit-service-r", "Edit service: svc-r"],
    ]);
  });

  it("offers Retry for a service that failed", () => {
    const failed = model("f", ["retry", "activity", "edit"], { state: "error" });
    expect(labelsOf([failed])[0]).toEqual(["command:retry-service-f", "Retry service: svc-f"]);
  });

  it("offers no Copy address while it does not run", () => {
    const stopped = model("s", ["start", "copyAddress", "edit"], {
      address: { copy: "localhost:8080", open: false, reach: "" },
    } as Partial<ServiceModel>);
    expect(labelsOf([stopped]).map(([key]) => key)).not.toContain("command:copy-address-service-s");
  });

  it("draws its kind's glyph on every entry", () => {
    const server = model("h", ["start", "edit"], { kind: "fileServer", type: "http" });
    for (const entry of ownEntries([running, server])) {
      const want = entry.key.endsWith("-h") ? SERVICE_KIND_ICONS.http : SERVICE_KIND_ICONS.local;
      expect(commandOf(entry).icon).toBe(want);
    }
  });

  it("opens its Activity and its editor as the row's menu does", () => {
    const [, , activity, edit] = ownEntries([running]).map(commandOf);
    activity.run();
    edit.run();
    expect(openServiceEditor.mock.calls).toEqual([
      ["tunnel", "r", "activity"],
      ["tunnel", "r", "settings"],
    ]);
  });

  it("copies its address as the row does", () => {
    commandOf(ownEntries([running])[1]).run();
    expect(copyServiceAddress).toHaveBeenCalledWith(running.address);
  });

  it("is found by the service's name", () => {
    const [results] = searchSections(serviceEntries([running]), "svc-r");
    expect(results.entries.map((e) => e.key)).toEqual(
      expect.arrayContaining([
        "command:stop-service-r",
        "command:copy-address-service-r",
        "command:activity-service-r",
        "command:edit-service-r",
      ])
    );
  });
});

describe("new-service entries (#8419)", () => {
  it("draw the glyph of the kind they make", () => {
    const fresh = serviceEntries([]).map(commandOf);
    const byKey = Object.fromEntries(fresh.map((e) => [e.key, e.icon]));
    expect(byKey["command:new-service-tunnel-local"]).toBe(SERVICE_KIND_ICONS.local);
    expect(byKey["command:new-service-tunnel-remote"]).toBe(SERVICE_KIND_ICONS.remote);
    expect(byKey["command:new-service-tunnel-dynamic"]).toBe(SERVICE_KIND_ICONS.dynamic);
    expect(byKey["command:new-service-server-http"]).toBe(SERVICE_KIND_ICONS.http);
    expect(byKey["command:new-service-server-ftp"]).toBe(SERVICE_KIND_ICONS.ftp);
    expect(byKey["command:new-service-server-tftp"]).toBe(SERVICE_KIND_ICONS.tftp);
  });

  it("rank above Stop all services when searching for a tunnel", () => {
    const stopAll: PaletteEntry = {
      kind: "command",
      key: "command:stop-all-services",
      label: "Stop all services",
      accelerator: null,
      available: true,
      aliases: ["Stop all tunnels", "Stop all file servers", "Stop all services"],
      service: true,
      run: () => {},
    };
    const [results] = searchSections([stopAll, ...serviceEntries([])], "tunnel");
    const keys = results.entries.map((e) => e.key);
    const lastNew = Math.max(
      ...keys.map((key, index) => (key.startsWith("command:new-service-tunnel") ? index : -1))
    );
    expect(lastNew).toBeGreaterThan(0);
    expect(keys.indexOf("command:stop-all-services")).toBeGreaterThan(lastNew);
  });
});
