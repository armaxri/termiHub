import { describe, expect, it } from "vitest";
import {
  isFrozenMenuState,
  monitorMenuActions,
  monitorMenuState,
  type MonitorMenuState,
} from "./MonitoringMenuState";

const base = { status: null, reason: null, paused: false, hasStats: true, loading: false };

describe("monitorMenuState (#8334)", () => {
  it("follows the status bar's precedence", () => {
    expect(monitorMenuState({ ...base, status: "live" })).toBe("live");
    expect(monitorMenuState({ ...base, status: "stale" })).toBe("stale");
    expect(monitorMenuState({ ...base, status: "reconnecting", paused: true })).toBe(
      "reconnecting"
    );
    expect(monitorMenuState({ ...base, status: "live", paused: true })).toBe("paused");
    expect(monitorMenuState({ ...base, status: "offline", paused: true })).toBe("offline");
    expect(monitorMenuState({ ...base, status: "offline", reason: "unsupported" })).toBe(
      "unsupported"
    );
  });

  it("names the stats-less states", () => {
    const none = { ...base, hasStats: false };
    expect(monitorMenuState({ ...none, status: "connecting" })).toBe("connecting");
    expect(monitorMenuState({ ...none, status: "live" })).toBe("waiting");
    expect(monitorMenuState({ ...none, status: "stale", reason: "silent" })).toBe("unavailable");
    expect(monitorMenuState({ ...none, status: "stale", reason: "unsupported" })).toBe(
      "unsupported"
    );
  });
});

describe("monitorMenuActions (#8334)", () => {
  const cases: [MonitorMenuState, boolean, boolean, boolean, boolean][] = [
    // state, pause, refresh, processes, retry
    ["live", true, true, true, false],
    ["stale", true, true, true, false],
    ["reconnecting", true, true, true, false],
    ["paused", true, true, true, false],
    ["waiting", true, true, true, false],
    ["connecting", false, true, true, false],
    ["unavailable", true, true, true, true],
    ["offline", false, false, false, true],
    ["unsupported", false, false, false, false],
  ];
  it.each(cases)("%s offers only what can act", (state, pause, refresh, processes, retry) => {
    expect(monitorMenuActions(state)).toEqual({ pause, refresh, processes, retry });
  });

  it("freezes the numbers of every state that stopped updating", () => {
    expect(isFrozenMenuState("live")).toBe(false);
    expect(isFrozenMenuState("waiting")).toBe(false);
    for (const s of ["stale", "reconnecting", "paused", "offline"] as const) {
      expect(isFrozenMenuState(s)).toBe(true);
    }
  });
});
