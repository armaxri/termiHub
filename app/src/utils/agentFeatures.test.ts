import { describe, it, expect } from "vitest";
import type { ConnectionConfig } from "@/types/terminal";
import { agentFeatureEnabled, agentIdOfConfig, agentPickableTypes } from "./agentFeatures";

describe("agentFeatureEnabled (#9472)", () => {
  it("reads each feature from its own switch", () => {
    const agent = {
      agentSettings: { enableDocker: false, enableFileBrowser: true, enableMonitoring: false },
    };
    expect(agentFeatureEnabled(agent, "docker")).toBe(false);
    expect(agentFeatureEnabled(agent, "fileBrowser")).toBe(true);
    expect(agentFeatureEnabled(agent, "monitoring")).toBe(false);
  });

  it("keeps a feature on for an unknown agent or a switch never saved", () => {
    expect(agentFeatureEnabled(undefined, "docker")).toBe(true);
    expect(agentFeatureEnabled(null, "fileBrowser")).toBe(true);
    expect(agentFeatureEnabled({ agentSettings: {} }, "monitoring")).toBe(true);
    expect(agentFeatureEnabled({ agentSettings: null }, "docker")).toBe(true);
  });
});

describe("agentIdOfConfig", () => {
  it("names the agent of an agent session only", () => {
    const agentTab = {
      type: "remote-session",
      config: { agentId: "ag", sessionType: "ssh" },
    } as ConnectionConfig;
    expect(agentIdOfConfig(agentTab)).toBe("ag");
    expect(agentIdOfConfig({ type: "ssh", config: { agentId: "x" } } as ConnectionConfig)).toBe(
      undefined
    );
    expect(agentIdOfConfig(undefined)).toBe(undefined);
  });
});

describe("agentPickableTypes (#9472)", () => {
  const types = [{ typeId: "local" }, { typeId: "docker" }, { typeId: "ssh" }];
  const off = { agentSettings: { enableDocker: false } };

  it("leaves Docker out while the agent's Docker switch is off", () => {
    expect(agentPickableTypes(types, off).map((t) => t.typeId)).toEqual(["local", "ssh"]);
  });

  it("keeps Docker while the switch is on", () => {
    const on = { agentSettings: { enableDocker: true } };
    expect(agentPickableTypes(types, on).map((t) => t.typeId)).toEqual(["local", "docker", "ssh"]);
  });

  it("keeps the type an existing Docker connection already has", () => {
    expect(agentPickableTypes(types, off, "docker").map((t) => t.typeId)).toEqual([
      "local",
      "docker",
      "ssh",
    ]);
  });
});
