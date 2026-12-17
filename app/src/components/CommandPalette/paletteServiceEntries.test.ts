import { describe, it, expect } from "vitest";
import type { ServiceActionId, ServiceModel } from "@/utils/serviceModel";
import { serviceEntries } from "./paletteServiceEntries";

function model(id: string, actions: ServiceActionId[], active?: number): ServiceModel {
  return {
    id,
    kind: "tunnel",
    name: `svc-${id}`,
    technical: "Local",
    what: "Forward a port",
    actions: actions.map((action) => ({ id: action, label: action })),
    counters: active === undefined ? undefined : { sent: 0, received: 0, active, total: active },
  } as unknown as ServiceModel;
}

const labelsOf = (models: ServiceModel[]) =>
  serviceEntries(models)
    .filter((e) => e.key.includes("-service-") && !e.key.includes("new-service"))
    .map((e) => [e.key, e.label]);

describe("serviceEntries (#6028, #6676)", () => {
  it("offers start for a stopped service and stop for a running one", () => {
    expect(labelsOf([model("a", ["start"]), model("b", ["stop"], 0)])).toEqual([
      ["command:start-service-a", "Start service: svc-a"],
      ["command:stop-service-b", "Stop service: svc-b"],
    ]);
  });

  it("names how many are connected on a stop", () => {
    expect(labelsOf([model("c", ["stop"], 2)])).toEqual([
      ["command:stop-service-c", "Stop service: svc-c (2 connected)"],
    ]);
  });

  it("lists nothing for a service that can neither start nor stop", () => {
    expect(labelsOf([model("d", [])])).toEqual([]);
  });

  it("lists every new-service entry under Services", () => {
    const fresh = serviceEntries([]);
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((e) => e.kind === "command" && e.service === true)).toBe(true);
  });
});
