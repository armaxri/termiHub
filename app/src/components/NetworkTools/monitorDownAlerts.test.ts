/** #6829: the activity-bar badge counts running monitors down and not yet seen. */
import { describe, it, expect, beforeEach } from "vitest";
import type { HttpMonitorState } from "@/types/network";
import { downMonitorCount, downMonitorLabel, useMonitorDownAlerts } from "./monitorDownAlerts";

function monitor(id: string, running = true, paused = false): HttpMonitorState {
  return { config: { id, url: "https://x" }, running, paused } as unknown as HttpMonitorState;
}

describe("monitor down alerts (#6829)", () => {
  beforeEach(() => useMonitorDownAlerts.setState({ downIds: [] }));

  it("marks a monitor once and clears it", () => {
    const { markDown, clear } = useMonitorDownAlerts.getState();
    markDown("a");
    markDown("a");
    markDown("b");
    expect(useMonitorDownAlerts.getState().downIds).toEqual(["a", "b"]);
    clear("a");
    expect(useMonitorDownAlerts.getState().downIds).toEqual(["b"]);
  });

  it("counts only running, unpaused monitors that are still listed", () => {
    const list = [monitor("up"), monitor("paused", true, true), monitor("stopped", false)];
    expect(downMonitorCount(["up", "paused", "stopped", "removed"], list)).toBe(1);
  });

  it("counts a marked monitor before the list has loaded", () => {
    expect(downMonitorCount(["a"], [])).toBe(1);
  });

  it("says the count in words", () => {
    expect(downMonitorLabel(1)).toBe("1 monitor down");
    expect(downMonitorLabel(3)).toBe("3 monitors down");
  });
});
