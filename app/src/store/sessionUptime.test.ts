/** How long a session ran before it ended, from the region's view (#8753). */
import { describe, it, expect, beforeEach } from "vitest";
import type { ProjectedSessionLifecycle } from "./sessionBridge";
import {
  connected as connectedLife,
  connecting as connectingLife,
  withExit,
} from "@/test/sessionLifecycleRegionTestHarness";
import {
  __resetSessionUptimeForTest,
  foldSessionUptime,
  sessionUptimeAtExit,
} from "./sessionUptime";

const connecting: ProjectedSessionLifecycle = connectingLife();
const connected: ProjectedSessionLifecycle = connectedLife();
const exited = withExit(connectedLife(), { reason: "clean", code: 127 });

describe("sessionUptime (#8753)", () => {
  beforeEach(() => __resetSessionUptimeForTest());

  it("measures from connected to the exit", () => {
    foldSessionUptime({}, {}, 0);
    foldSessionUptime({ t: connecting }, {}, 1_000);
    foldSessionUptime({ t: connected }, { t: connecting }, 4_000);
    expect(sessionUptimeAtExit("t")).toBeUndefined();
    foldSessionUptime({ t: exited }, { t: connected }, 4_300);
    expect(sessionUptimeAtExit("t")).toBe(300);
  });

  it("restarts the clock when a restarted session goes live again", () => {
    foldSessionUptime({}, {}, 0);
    foldSessionUptime({ t: connected }, {}, 0);
    foldSessionUptime({ t: exited }, { t: connected }, 10_000);
    expect(sessionUptimeAtExit("t")).toBe(10_000);
    foldSessionUptime({ t: connecting }, { t: exited }, 20_000);
    expect(sessionUptimeAtExit("t")).toBeUndefined();
    foldSessionUptime({ t: exited }, { t: connecting }, 20_100);
    expect(sessionUptimeAtExit("t")).toBe(100);
  });

  it("counts a session first seen already ended as no uptime, unless restored", () => {
    foldSessionUptime({ old: exited }, {}, 0);
    expect(sessionUptimeAtExit("old")).toBeUndefined();
    foldSessionUptime({ old: exited, fresh: exited }, { old: exited }, 5_000);
    expect(sessionUptimeAtExit("fresh")).toBe(0);
  });

  it("forgets a session that left the view", () => {
    foldSessionUptime({}, {}, 0);
    foldSessionUptime({ t: connected }, {}, 0);
    foldSessionUptime({ t: exited }, { t: connected }, 100);
    foldSessionUptime({}, { t: exited }, 200);
    expect(sessionUptimeAtExit("t")).toBeUndefined();
  });
});
