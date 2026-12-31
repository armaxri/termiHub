import { describe, it, expect } from "vitest";
import type { UpdateChip } from "@/components/StatusBar/updateChipState";
import {
  agentsBadge,
  automationsBadge,
  agentsChipCopy,
  agentsChipShortCount,
  appUpdateAttention,
  keychainAttention,
  monitoringChipShortCount,
  passwordsAttention,
  schedulesBlockedCount,
  serviceLookLabels,
  settingsNavAttention,
  servicesAttentionTone,
  servicesBadge,
  servicesChipShortCount,
  servicesChipText,
  updateCount,
  updatesAvailableLabel,
} from "./attention";

const chip = (kind: UpdateChip["kind"], dot: UpdateChip["dot"]): UpdateChip => ({
  kind,
  label: "",
  title: "",
  dot,
  action: "showPopup",
});

describe("one attention vocabulary (#6901)", () => {
  it("counts updates in words", () => {
    expect(updateCount(1)).toBe("1 update");
    expect(updateCount(3)).toBe("3 updates");
    expect(updatesAvailableLabel(1)).toBe("1 update available");
    expect(updatesAvailableLabel(2)).toBe("2 updates available");
  });

  it("names the app update's dot by what is left to do", () => {
    expect(appUpdateAttention(null)).toBeNull();
    expect(appUpdateAttention(chip("available", "notice"))).toEqual({
      tone: "notice",
      label: "Update available",
    });
    expect(appUpdateAttention(chip("available", "error"))).toEqual({
      tone: "error",
      label: "Security update available",
    });
    expect(appUpdateAttention(chip("downloading", "notice"))?.label).toBe("Update downloading");
    expect(appUpdateAttention(chip("ready", "notice"))?.label).toBe("Restart to update");
  });

  it("puts no dot on a skipped version: it waits for nothing", () => {
    expect(appUpdateAttention(chip("skipped", null))).toBeNull();
  });

  it("gives Services red for an error and amber for what is in doubt or waits", () => {
    expect(servicesAttentionTone([])).toBeNull();
    expect(servicesAttentionTone(["notKnown"])).toBe("notice");
    expect(servicesAttentionTone(["waiting"])).toBe("notice");
    expect(servicesAttentionTone(["waiting", "error"])).toBe("error");
  });

  it("gives a reconnecting tunnel the amber dot, too (#7091)", () => {
    expect(servicesAttentionTone(["reconnecting"])).toBe("notice");
    expect(servicesAttentionTone(["reconnecting", "error"])).toBe("error");
  });
});

describe("the Services badge (#7091)", () => {
  const model = (health: string, state = "failed") => ({ health, state }) as never;

  it("has none when nothing needs a look", () => {
    expect(servicesBadge([])).toBeNull();
  });

  it("counts errors in red and says them", () => {
    expect(servicesBadge([model("error"), model("error"), model("error")])).toEqual({
      count: 3,
      tone: "error",
      label: "3 errors",
    });
  });

  it("counts what is in doubt or waits in amber, the most urgent first", () => {
    expect(servicesBadge([model("notKnown")])).toEqual({
      count: 1,
      tone: "notice",
      label: "1 offline",
    });
    const mixed = [model("waiting"), model("notKnown"), model("error")];
    expect(servicesBadge(mixed)?.tone).toBe("error");
    expect(servicesBadge(mixed)?.label).toBe("1 error, 1 offline, 1 waiting");
    expect(serviceLookLabels(mixed)).toEqual(["1 error", "1 offline", "1 waiting"]);
  });
});

describe("a service that runs but fails (#8499)", () => {
  const model = (health: string, state = "running") => ({ health, state }) as never;

  it("is counted in amber after the errors, by its word", () => {
    expect(servicesBadge([model("failing")])).toEqual({
      count: 1,
      tone: "notice",
      label: "1 failing",
    });
    const mixed = [model("notKnown", "notReachable"), model("failing"), model("error", "error")];
    expect(serviceLookLabels(mixed)).toEqual(["1 error", "1 failing", "1 offline"]);
  });
});

describe("the Services chip's words (#8756)", () => {
  const model = (health: string, state = "running") => ({ health, state }) as never;
  const text = (tunnels: number, servers: number, reconnecting = 0, attention: never[] = []) =>
    servicesChipText({ tunnels, servers, reconnecting, attention });

  it("names the running ones by their kind when there is one kind", () => {
    expect(text(2, 0)).toBe("2 tunnels running");
    expect(text(0, 1)).toBe("1 file server running");
    expect(text(1, 0)).toBe("1 tunnel running");
  });

  it("calls a mix of kinds services", () => {
    expect(text(1, 1)).toBe("2 services running");
  });

  it("says what needs a look after the running ones, by its rows' word", () => {
    expect(text(1, 1, 0, [model("error", "error")])).toBe("2 services running · 1 error");
    expect(text(2, 0, 1)).toBe("2 tunnels running · 1 reconnecting");
  });

  it("names the services on the first count when nothing runs", () => {
    expect(text(0, 0, 0, [model("error", "error")])).toBe("1 service error");
    expect(text(0, 0, 0, [model("error", "error"), model("error", "error")])).toBe(
      "2 service errors"
    );
    expect(text(0, 0, 0, [model("notKnown", "notReachable"), model("error", "error")])).toBe(
      "1 service error · 1 offline"
    );
    expect(text(0, 0, 2)).toBe("2 services reconnecting");
  });

  it("is empty with nothing to count", () => {
    expect(text(0, 0)).toBe("");
  });
});

describe("agents that failed (#7128)", () => {
  const counts = (connected: number, reconnecting = 0, failed = 0, updates = 0) => ({
    connected,
    reconnecting,
    failed,
    updates,
  });

  it("badges failed runs and blocked schedules on Automations (#9496)", () => {
    expect(automationsBadge(0, 0)).toBeNull();
    expect(automationsBadge(1, 0)).toEqual({ count: 1, tone: "error", label: "1 run failed" });
    expect(automationsBadge(0, 2)).toEqual({
      count: 2,
      tone: "notice",
      label: "2 schedules blocked",
    });
    expect(automationsBadge(1, 1)).toEqual({
      count: 2,
      tone: "error",
      label: "1 run failed, 1 schedule blocked",
    });
    expect(automationsBadge(3, 0)?.label).toBe("3 runs failed");
  });

  it("badges failed agents in red on Connections", () => {
    expect(agentsBadge(0)).toBeNull();
    expect(agentsBadge(1)).toEqual({ count: 1, tone: "error", label: "1 agent failed" });
    expect(agentsBadge(2)?.label).toBe("2 agents failed");
  });

  it("has no chip without an agent to speak of", () => {
    expect(agentsChipCopy(counts(0))).toBeNull();
  });

  it("keeps the connected-only words", () => {
    expect(agentsChipCopy(counts(2))).toEqual({
      text: "2 agents",
      label: "2 agents connected — click to open Connections",
      tone: null,
    });
    expect(agentsChipCopy(counts(1, 0, 0, 1))).toEqual({
      text: "1 agent · 1 update",
      label: "1 agent · 1 update available — click to open Connections",
      tone: "notice",
    });
  });

  it("stays when the only agent failed, in red", () => {
    expect(agentsChipCopy(counts(0, 0, 1))).toEqual({
      text: "1 agent failed",
      label: "1 agent failed — click to open Connections",
      tone: "error",
    });
  });

  it("counts failed and reconnecting agents next to the connected ones", () => {
    // Each count names its state, so "1" never reads as the total (#8524),
    // and the agents once, up front, in the bar too (#8756).
    expect(agentsChipCopy(counts(1, 0, 2))).toEqual({
      text: "1 agent connected · 2 failed",
      label: "1 agent connected, 2 failed — click to open Connections",
      tone: "error",
    });
    expect(agentsChipCopy(counts(1, 1, 1))?.text).toBe(
      "1 agent connected · 1 reconnecting · 1 failed"
    );
    expect(agentsChipCopy(counts(1, 0, 1))).toEqual({
      text: "1 agent connected · 1 failed",
      label: "1 agent connected, 1 failed — click to open Connections",
      tone: "error",
    });
    expect(agentsChipCopy(counts(2, 1, 0, 1))).toEqual({
      text: "2 agents connected · 1 reconnecting · 1 update",
      label: "2 agents connected, 1 reconnecting, 1 update available — click to open Connections",
      tone: "notice",
    });
    expect(agentsChipCopy(counts(0, 2, 1))).toEqual({
      text: "2 agents reconnecting · 1 failed",
      label: "2 agents reconnecting, 1 failed — click to open Connections",
      tone: "error",
    });
  });

  it("names the agents when only one state is counted", () => {
    expect(agentsChipCopy(counts(1))?.text).toBe("1 agent");
    expect(agentsChipCopy(counts(0, 1))?.text).toBe("1 agent reconnecting");
    expect(agentsChipCopy(counts(0, 0, 3))?.text).toBe("3 agents failed");
  });

  it("counts a required update among the updates, red and named (#8268)", () => {
    expect(agentsChipCopy({ ...counts(1), requiredUpdates: 1 })).toEqual({
      text: "1 agent · 1 update",
      label: "1 agent · 1 update required — click to open Connections",
      tone: "error",
    });
    expect(agentsChipCopy({ ...counts(2, 0, 1, 1), requiredUpdates: 1 })).toEqual({
      text: "2 agents connected · 1 failed · 2 updates",
      label:
        "2 agents connected, 1 failed, 1 update required, 1 update available — click to open Connections",
      tone: "error",
    });
  });
});

describe("Settings nav attention (#7141)", () => {
  const keychainDown = { mode: "os_keychain", status: "unavailable" } as const;
  const notChosen = { mode: "none", status: "unavailable", storageChosen: false } as const;

  it("marks Passwords while the keychain can't be reached", () => {
    expect(keychainAttention(keychainDown)).toEqual({
      tone: "notice",
      // jsdom is neither Windows nor a Mac: the Linux keyring (#7183).
      label: "Keyring unavailable",
    });
    expect(passwordsAttention(keychainDown)?.label).toBe("Keyring unavailable");
    expect(keychainAttention({ mode: "os_keychain", status: "unlocked" })).toBeNull();
  });

  it("marks Passwords while no storage was chosen, never after a choice", () => {
    expect(passwordsAttention(notChosen)).toEqual({
      tone: "notice",
      label: "Password storage not chosen",
    });
    expect(passwordsAttention({ mode: "none", status: "unavailable", storageChosen: true })).toBe(
      null
    );
    expect(passwordsAttention({ mode: "master_password", status: "locked" })).toBeNull();
    expect(passwordsAttention(null)).toBeNull();
  });

  it("marks Passwords, Updates and Plugins from the gear's and status bar's sources", () => {
    expect(
      settingsNavAttention({
        credentialStatus: keychainDown,
        updateChip: chip("available", "error"),
        pluginUpdates: 2,
      })
    ).toEqual({
      security: { tone: "notice", label: "Keyring unavailable" },
      updates: { tone: "error", label: "Security update available" },
      plugins: { tone: "notice", label: "2 updates available" },
    });
  });

  it("marks Keyboard while shortcuts share a key (#8910)", () => {
    expect(
      settingsNavAttention({
        credentialStatus: null,
        updateChip: null,
        pluginUpdates: 0,
        keyboardCollisions: 2,
      })
    ).toEqual({ keyboard: { tone: "notice", label: "2 shortcuts share a key" } });
  });

  it("marks nothing when nothing waits", () => {
    expect(
      settingsNavAttention({
        credentialStatus: { mode: "master_password", status: "unlocked" },
        updateChip: null,
        pluginUpdates: 0,
      })
    ).toEqual({});
  });
});

describe("the schedule chip's blocked count (#8539)", () => {
  it("counts each schedule once", () => {
    expect(schedulesBlockedCount(1, 1, "blocked")).toBe("1 schedule blocked");
    expect(schedulesBlockedCount(2, 2, "blocked")).toBe("2 schedules blocked");
    expect(schedulesBlockedCount(1, 3, "blocked")).toBe("1 of 3 schedules blocked");
    expect(schedulesBlockedCount(2, 3, "blocked")).toBe("2 of 3 schedules blocked");
  });
});

describe("a shrunk chip shows the count its mark is about (#9915)", () => {
  const agents = (connected: number, reconnecting = 0, failed = 0, updates = 0, required = 0) => ({
    connected,
    reconnecting,
    failed,
    updates,
    requiredUpdates: required,
  });

  it("keeps the leading number of a healthy agents chip", () => {
    expect(agentsChipShortCount(agents(2))).toBeUndefined();
  });

  it("shows the failed agents, not the connected ones, beside the red mark", () => {
    // "3 agents connected · 1 failed" shrinks to 1, never 3.
    expect(agentsChipCopy(agents(3, 0, 1))?.text).toBe("3 agents connected · 1 failed");
    expect(agentsChipShortCount(agents(3, 0, 1))).toBe(1);
    expect(agentsChipShortCount(agents(1, 2, 2))).toBe(2);
    // A required update is red too: it counts with the failed ones.
    expect(agentsChipShortCount(agents(3, 0, 1, 0, 1))).toBe(2);
    expect(agentsChipShortCount(agents(3, 0, 0, 0, 1))).toBe(1);
  });

  it("shows the agents in doubt beside the amber mark", () => {
    expect(agentsChipShortCount(agents(3, 1))).toBe(1);
    expect(agentsChipShortCount(agents(3, 0, 0, 2))).toBe(2);
    expect(agentsChipShortCount(agents(2, 1, 0, 1))).toBe(2);
  });

  it("shows every agent when all of them failed", () => {
    expect(agentsChipShortCount(agents(0, 0, 3))).toBe(3);
  });

  it("keeps the leading number of a healthy services chip", () => {
    expect(servicesChipShortCount([])).toBeUndefined();
  });

  it("shows the services with an error beside the red mark", () => {
    // "3 services running · 1 error" shrinks to 1.
    expect(servicesChipShortCount(["error"])).toBe(1);
    expect(servicesChipShortCount(["error", "notKnown", "error"])).toBe(2);
    expect(servicesChipShortCount(["error", "error"])).toBe(2);
  });

  it("shows the services in doubt beside the amber mark", () => {
    expect(servicesChipShortCount(["notKnown"])).toBe(1);
    expect(servicesChipShortCount(["reconnecting", "failing", "waiting"])).toBe(3);
  });

  it("keeps the leading number when monitoring has nothing to say", () => {
    expect(monitoringChipShortCount({ criticalHosts: 0, warningHosts: 0, downMonitors: 0 })).toBe(
      undefined
    );
  });

  it("shows what is red beside monitoring's red mark", () => {
    // "2 hosts need a look · 1 monitor down", red for the monitor: 1.
    expect(monitoringChipShortCount({ criticalHosts: 0, warningHosts: 2, downMonitors: 1 })).toBe(
      1
    );
    expect(monitoringChipShortCount({ criticalHosts: 1, warningHosts: 1, downMonitors: 0 })).toBe(
      1
    );
    expect(monitoringChipShortCount({ criticalHosts: 2, warningHosts: 0, downMonitors: 1 })).toBe(
      3
    );
  });

  it("shows the hosts in doubt beside monitoring's amber mark", () => {
    expect(monitoringChipShortCount({ criticalHosts: 0, warningHosts: 2, downMonitors: 0 })).toBe(
      2
    );
  });
});
