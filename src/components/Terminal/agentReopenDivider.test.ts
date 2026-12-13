/**
 * A serial port the agent reopened in place (#7394) gets a dim "— reconnected
 * hh:mm:ss —" divider (#7484), like every other reconnect: it marks the gap and
 * moves the device's next output below the earlier line.
 */
import { describe, expect, it, vi } from "vitest";
import type { ProjectedSessionLifecycle } from "@/store/sessionBridge";
import { connected, reconnecting } from "@/test/sessionLifecycleRegionTestHarness";
import { agentReopenDividerFor, isAgentInPlaceReopen } from "./agentReopenDivider";

const agentStep = (life: ProjectedSessionLifecycle): ProjectedSessionLifecycle => ({
  ...life,
  agentReconnect: true,
});

describe("isAgentInPlaceReopen (#7484)", () => {
  it("is the agent's own loop ending connected", () => {
    const before = agentStep(reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 }));
    expect(isAgentInPlaceReopen(before, connected())).toBe(true);
  });

  it("also counts a reopen straight from the wait for the device", () => {
    const before = {
      ...agentStep(reconnecting({ phase: "waiting", attempt: 0, delayMs: 0 })),
      waitingForDevice: "/dev/ttyUSB0",
    };
    expect(isAgentInPlaceReopen(before, connected())).toBe(true);
  });

  it("ignores the desktop's own loop, which writes its own marker", () => {
    const before = reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 });
    expect(isAgentInPlaceReopen(before, connected())).toBe(false);
  });

  it("ignores a session that stays connected or is still reconnecting", () => {
    expect(isAgentInPlaceReopen(connected(), connected())).toBe(false);
    const step = agentStep(reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 }));
    expect(isAgentInPlaceReopen(step, step)).toBe(false);
    expect(isAgentInPlaceReopen(undefined, connected())).toBe(false);
    expect(isAgentInPlaceReopen(step, undefined)).toBe(false);
  });
});

describe("agentReopenDividerFor (#7484)", () => {
  it("writes the serial reconnect marker, dim, on its own line", () => {
    const at = new Date(2026, 11, 13, 16, 3, 51);
    expect(agentReopenDividerFor(at)).toBe("\r\n\x1b[90m— reconnected 16:03:51 —\x1b[0m");
  });

  it("is what the region listener writes on the reopen edge", async () => {
    const { watchAgentInPlaceReopen } = await import("./agentReopenDivider");
    const listeners: Array<
      (
        n: Record<string, ProjectedSessionLifecycle>,
        p: Record<string, ProjectedSessionLifecycle>
      ) => void
    > = [];
    const subscribe = vi.fn((l: (typeof listeners)[number]) => {
      listeners.push(l);
      return () => undefined;
    });
    const write = vi.fn();
    watchAgentInPlaceReopen("t1", write, subscribe);
    const before = agentStep(reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 }));
    listeners[0]({ t1: connected(), other: connected() }, { t1: before, other: connected() });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toContain("— reconnected ");
    // Another tab's reopen is not this tab's.
    listeners[0]({ t1: connected(), other: connected() }, { t1: connected(), other: before });
    expect(write).toHaveBeenCalledTimes(1);
  });
});
