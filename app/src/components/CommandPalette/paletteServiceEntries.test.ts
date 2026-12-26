import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ServiceActionId, ServiceModel } from "@/utils/serviceModel";
import type { ServiceEntry } from "@/utils/serviceRows";
import { SERVICE_HOP_ICON, SERVICE_KIND_ICONS } from "@/utils/serviceKindIcons";
import { kindWords } from "@/components/ServicesSidebar/useServiceEntries";
import { searchSections } from "./paletteRanking";
import { settingEntries } from "./paletteRootEntries";
import type { PaletteEntry } from "./paletteEntry";

const openServiceEditor = vi.fn();
vi.mock("@/components/ServiceEditor/openServiceEditor", () => ({
  openServiceEditor: (...args: unknown[]) => openServiceEditor(...args),
}));
const copyServiceAddress = vi.fn(() => Promise.resolve());
vi.mock("@/components/ServiceListItem/copyServiceAddress", () => ({
  copyServiceAddress: (...args: unknown[]) => copyServiceAddress(...(args as [])),
}));

import { serviceEntries as entriesOf } from "./paletteServiceEntries";

const takeStep = vi.fn();

/** The palette's service entries for `models`, each listed as the sidebar lists it. */
function serviceEntries(models: (ServiceModel | ServiceEntry)[]): PaletteEntry[] {
  const listed = models.map((m) => ("model" in m ? m : { model: m, texts: kindWords(m) }));
  return entriesOf(listed, takeStep);
}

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
    nextSteps: [],
    actions: actions.map((action) => ({
      id: action,
      label: action,
      shortcut: ["start", "stop", "stopWaiting", "retry"].includes(action) ? "Space" : undefined,
    })),
    counters: active === undefined ? undefined : { sent: 0, received: 0, active, total: active },
    ...rest,
  } as unknown as ServiceModel;
}

const ownEntries = (models: (ServiceModel | ServiceEntry)[]) =>
  serviceEntries(models).filter(
    (e) => e.key.includes("-service-") && !e.key.includes("new-service")
  );
const commandOf = (entry: PaletteEntry) => entry as Extract<PaletteEntry, { kind: "command" }>;
/** Each entry's key and the verb phrase a search finds it by (#8737). */
const phrasesOf = (models: (ServiceModel | ServiceEntry)[]) =>
  ownEntries(models).map((e) => [e.key, commandOf(e).searchText]);

beforeEach(() => {
  openServiceEditor.mockClear();
  copyServiceAddress.mockClear();
  takeStep.mockClear();
});

describe("serviceEntries (#6028, #6676)", () => {
  it("offers start for a stopped service and stop for a running one", () => {
    expect(phrasesOf([model("a", ["start"]), model("b", ["stop"], { active: 0 })])).toEqual([
      ["command:start-service-a", "Start service: svc-a"],
      ["command:stop-service-b", "Stop service: svc-b"],
    ]);
  });

  it("names how many are connected on a stop", () => {
    expect(phrasesOf([model("c", ["stop"], { active: 2 })])).toEqual([
      ["command:stop-service-c", "Stop service: svc-c (2 connected)"],
    ]);
  });

  it("lists nothing for a service that offers none of its actions", () => {
    expect(phrasesOf([model("d", [])])).toEqual([]);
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
    expect(phrasesOf([running])).toEqual([
      ["command:stop-service-r", "Stop service: svc-r"],
      ["command:copy-address-service-r", "Copy service address: svc-r"],
      ["command:activity-service-r", "Show service activity: svc-r"],
      ["command:edit-service-r", "Edit service: svc-r"],
    ]);
  });

  it("offers Retry for a service that failed", () => {
    const failed = model("f", ["retry", "activity", "edit"], { state: "error" });
    expect(phrasesOf([failed])[0]).toEqual(["command:retry-service-f", "Retry service: svc-f"]);
  });

  it("offers no Copy address while it does not run", () => {
    const stopped = model("s", ["start", "copyAddress", "edit"], {
      address: { copy: "localhost:8080", open: false, reach: "" },
    } as Partial<ServiceModel>);
    expect(phrasesOf([stopped]).map(([key]) => key)).not.toContain(
      "command:copy-address-service-s"
    );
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

describe("a service's rows lead with its name (#8737)", () => {
  const running = model("r", ["stop", "copyAddress", "activity", "edit"], {
    name: "Shop",
    state: "running",
    address: { copy: "localhost:8080", open: false, reach: "This computer" },
    active: 2,
  } as Partial<ServiceModel> & { active: number });

  it("names the service on every row and says its action at the end", () => {
    const rows = ownEntries([running]).map(commandOf);
    expect(rows.map((e) => [e.label, e.does])).toEqual([
      ["Shop", "Stop · 2 connected"],
      ["Shop", "Copy address"],
      ["Shop", "Show activity"],
      ["Shop", "Edit"],
    ]);
    expect(rows.every((e) => e.subject === "service:r")).toBe(true);
  });

  it("is still found by its verb: “stop shop” finds Stop", () => {
    const [results] = searchSections(serviceEntries([running]), "stop shop");
    expect(results.entries[0].key).toBe("command:stop-service-r");
  });

  it("lists its run control first when its name is typed", () => {
    const [results] = searchSections(serviceEntries([running]), "shop");
    expect(results.entries.map((e) => e.key).slice(0, 4)).toEqual([
      "command:stop-service-r",
      "command:copy-address-service-r",
      "command:activity-service-r",
      "command:edit-service-r",
    ]);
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

describe("the palette matches the user's view of services (#8500)", () => {
  const portTaken = model("docs", ["retry", "activity", "edit"], {
    kind: "fileServer",
    type: "http",
    name: "Docs",
    state: "error",
    reason: "Port 8080 is already in use",
    nextSteps: [
      { id: "usePort", label: "Use 8081", port: 8081, fix: true },
      { id: "edit", label: "Change port" },
    ],
  });

  it("finds a user's tunnels and file servers by their kind", () => {
    const tunnel = model("t", ["start"], { name: "Shop database" });
    const server = model("s", ["start"], { kind: "fileServer", type: "ftp", name: "Drop box" });
    const find = (query: string) =>
      searchSections(serviceEntries([tunnel, server]), query)
        .flatMap((section) => section.entries)
        .map((e) => e.key);
    expect(find("tunnel")).toContain("command:start-service-t");
    expect(find("tunnel")).not.toContain("command:start-service-s");
    expect(find("file server")).toContain("command:start-service-s");
    expect(find("file server")).not.toContain("command:start-service-t");
  });

  it("offers the step that clears the reason, as the row's hover action, not Retry", () => {
    const entries = ownEntries([portTaken]).map(commandOf);
    expect(entries[0].key).toBe("command:fix-service-docs");
    expect(entries[0].searchText).toBe("Use 8081: Docs");
    expect(entries.map((e) => e.key)).not.toContain("command:retry-service-docs");
    entries[0].run();
    expect(takeStep).toHaveBeenCalledWith(portTaken, portTaken.nextSteps[0]);
  });

  it("names a fix that edits its connection as the row does", () => {
    const refused = model("db", ["retry", "edit"], {
      name: "Shop database",
      state: "error",
      reason: "Sign-in refused",
      nextSteps: [{ id: "editConnection", label: "Edit connection", fix: true }],
    });
    expect(phrasesOf([refused])[0]).toEqual([
      "command:fix-service-db",
      "Edit connection: Shop database",
    ]);
  });

  it("keeps Retry where nothing else helps, as the row does", () => {
    const timedOut = model("x", ["retry", "edit"], { state: "error", reason: "Timed out" });
    expect(phrasesOf([timedOut])[0]).toEqual(["command:retry-service-x", "Retry service: svc-x"]);
  });

  it("offers Stop and the step that makes a failing one work", () => {
    const failing = model("f", ["stop", "edit"], {
      state: "running",
      health: "failing",
      reason: "Nothing answers at db:5432",
      nextSteps: [{ id: "edit", label: "Edit what to reach" }],
    } as Partial<ServiceModel>);
    expect(phrasesOf([failing]).slice(0, 2)).toEqual([
      ["command:stop-service-f", "Stop service: svc-f"],
      ["command:fix-service-f", "Edit what to reach: svc-f"],
    ]);
  });

  it("offers Restart while saved changes wait, and still Stop", () => {
    const pending = model("p", ["stop", "restart", "edit"], {
      state: "running",
      restartPending: true,
      actions: [
        { id: "stop", label: "Stop" },
        { id: "restart", label: "Restart", shortcut: "Space" },
        { id: "edit", label: "Edit", shortcut: "Enter" },
      ],
    } as Partial<ServiceModel>);
    expect(phrasesOf([pending]).slice(0, 2)).toEqual([
      ["command:restart-service-p", "Restart service: svc-p"],
      ["command:stop-service-p", "Stop service: svc-p"],
    ]);
  });

  it("names a hop after its parent and draws the link its row draws", () => {
    const parent = model("shop", ["stop"], { name: "Shop database", type: "remote" });
    const hop = model("hop", ["stop", "copyAddress"], {
      name: "On this computer",
      state: "running",
      address: { copy: "localhost:5432", open: false, reach: "" },
    } as Partial<ServiceModel>);
    const entries = ownEntries([
      { model: parent, texts: [] },
      { model: hop, parentId: "shop", texts: [] },
    ]).filter((e) => e.key.endsWith("-hop"));
    expect(entries.map((e) => commandOf(e).searchText)).toEqual([
      "Stop service: Shop database (hop on this computer)",
      "Copy service address: Shop database (hop on this computer)",
    ]);
    for (const entry of entries) expect(commandOf(entry).icon).toBe(SERVICE_HOP_ICON);
  });

  it("keeps a hop's own name when the user gave it one", () => {
    const parent = model("shop", ["stop"], { name: "Shop database" });
    const hop = model("hop", ["stop"], { name: "Laptop end" });
    const [entry] = ownEntries([
      { model: parent, texts: [] },
      { model: hop, parentId: "shop", texts: [] },
    ]).filter((e) => e.key.endsWith("-hop"));
    expect(commandOf(entry).searchText).toBe("Stop service: Laptop end");
  });
});

describe("a search by kind lists each service once (#9041)", () => {
  /** Nine running tunnels, each with its run control, Copy address, Activity and Edit. */
  const names = ["Build cache", "Grafana", "Jenkins", "Kibana", "Mail relay"];
  names.push("Postgres", "Redis", "Shop database", "Wiki");
  const tunnels = names.map((name, i) =>
    model(`t${i}`, ["stop", "copyAddress", "activity", "edit"], {
      name,
      state: "running",
      active: 1,
      address: { copy: `localhost:80${i}0`, open: false, reach: "This computer" },
    } as Partial<ServiceModel>)
  );
  const search = (query: string) =>
    searchSections([...serviceEntries(tunnels), ...settingEntries(false)], query).flatMap(
      (section) => section.entries
    );
  const keysOf = (entries: PaletteEntry[]) => entries.map((e) => e.key);

  it("lists nine tunnel rows, one per tunnel, before any setting or other new service", () => {
    const results = search("tunnel");
    // The user's words beat the app's (#9090): the two new-tunnel commands
    // name "tunnel" on their rows, so they lead; the tunnels follow, found by
    // the whole word of what they are (#9041).
    expect(keysOf(results.slice(0, 2)).sort()).toEqual([
      "command:new-service-tunnel-local",
      "command:new-service-tunnel-remote",
    ]);
    const first = results.slice(2, 11);
    expect(first.map((e) => e.label)).toEqual(tunnels.map((t) => t.name));
    // Each is its row's run control, as the empty list shows it (#8737).
    expect(keysOf(first)).toEqual(tunnels.map((t) => `command:stop-service-${t.id}`));
    // No second action of a tunnel anywhere in the list.
    const own = results.filter((e) => /-service-t\d$/.test(e.key));
    expect(own).toHaveLength(9);
    const keys = keysOf(results);
    expect(keys.indexOf("setting:confirmUndoableDelete")).toBeGreaterThan(10);
    expect(keys.indexOf("command:new-service-tunnel-dynamic")).toBeGreaterThan(10);
  });

  it("still lists each of a tunnel's actions when its name is typed", () => {
    expect(keysOf(search("kibana"))).toEqual([
      "command:stop-service-t3",
      "command:copy-address-service-t3",
      "command:activity-service-t3",
      "command:edit-service-t3",
    ]);
  });

  it("still lists an action of every tunnel when its verb is typed", () => {
    const keys = keysOf(search("copy service address"));
    expect(keys).toEqual(tunnels.map((t) => `command:copy-address-service-${t.id}`));
  });

  it("runs a tunnel row's run control on Enter", () => {
    const tunnel = search("tunnel").find((e) => e.key === "command:stop-service-t0");
    expect(commandOf(tunnel!).does).toBe("Stop · 1 connected");
  });
});
