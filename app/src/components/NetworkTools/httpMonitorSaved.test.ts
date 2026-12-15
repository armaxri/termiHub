import { describe, it, expect } from "vitest";
import type { HttpMonitorState } from "@/types/network";
import { savedStatusNow } from "./httpMonitorSaved";
import type { SavedStatus } from "./HttpMonitorEditor";

function monitor(id: string, running: boolean): HttpMonitorState {
  return {
    config: {
      id,
      url: "http://127.0.0.1:1/health",
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
    },
    running,
    paused: false,
  };
}

const started: SavedStatus = {
  name: "Shop",
  monitorId: "m1",
  ran: true,
  message: "Saved and started “Shop”.",
  detail: "It is listed under Monitors, where it is started and stopped.",
};

describe("savedStatusNow (#6696)", () => {
  it("keeps 'started' while the saved monitor runs", () => {
    expect(savedStatusNow(started, [monitor("m1", true)])).toBe(started);
  });

  it("says the monitor has stopped once the backend lists it stopped", () => {
    const now = savedStatusNow(started, [monitor("m1", false)]);
    expect(now?.message).toBe("Saved “Shop”. It has stopped since.");
    expect(now?.message).not.toMatch(/started/);
    expect(now?.detail).toBe(started.detail);
  });

  it("keeps the line while the list does not have the monitor yet", () => {
    expect(savedStatusNow(started, [])).toBe(started);
  });

  it("leaves a save that did not start anything alone", () => {
    const plain = { ...started, ran: false, message: "Saved “Shop”." };
    expect(savedStatusNow(plain, [monitor("m1", false)])).toBe(plain);
  });

  it("passes no status through", () => {
    expect(savedStatusNow(null, [monitor("m1", false)])).toBeNull();
  });
});
