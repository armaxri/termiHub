/**
 * Background hosts that need a look are alerted like down HTTP monitors
 * (#9206): one toast per episode, which the notification bell keeps.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("sonner", () => ({
  toast: {
    loading: vi.fn(() => "id"),
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  },
}));

const active = vi.hoisted(() => ({ key: null as string | null }));
vi.mock("@/store/tabQueries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/tabQueries")>()),
  monitorKeyForTab: () => active.key,
}));

import { getToastHistory, resetToastHistory } from "@/components/ui/Toast/toastHistory";
import { __emitSettingsViewForTest, DEFAULT_SETTINGS_VIEW } from "@/store/settingsBridge";
import type { SystemMonitorsView } from "@/store/systemMonitorBridge";
import type { MonitoringEntry, SystemStats } from "@/types/monitoring";
import {
  HOST_ALERT_SUSTAINED_SAMPLES,
  useHostMonitorAlerts,
} from "@/components/StatusBar/hostMonitorAlerts";
import { createHostMonitorAlertListener } from "./useHostMonitorNotifications";

let version = 1;
function settings(overrides: Record<string, unknown> = {}) {
  __emitSettingsViewForTest({ ...DEFAULT_SETTINGS_VIEW, ...overrides }, version++);
}

function view(key: string, overrides: Partial<MonitoringEntry>): SystemMonitorsView {
  const entry: MonitoringEntry = {
    key,
    host: "deploy@build-box-01",
    monitorSessionId: key,
    stats: { hostname: "build-box-01", diskUsedPercent: 50, memoryUsedPercent: 40 } as SystemStats,
    loading: false,
    error: null,
    status: "live",
    sampleCount: 1,
    paused: false,
    intervalMs: 2000,
    ...overrides,
  };
  return { monitors: { [key]: entry }, statsCache: {} } as SystemMonitorsView;
}

function diskSamples(listener: (v: SystemMonitorsView) => void, key: string, percent: number) {
  for (let i = 0; i < HOST_ALERT_SUSTAINED_SAMPLES; i++) {
    listener(
      view(key, {
        stats: { hostname: "build-box-01", diskUsedPercent: percent } as SystemStats,
        sampleCount: 100 + i,
      })
    );
  }
}

const messages = () => getToastHistory().entries.map((e) => `${e.kind}:${e.message}`);

beforeEach(() => {
  resetToastHistory();
  useHostMonitorAlerts.setState({ hosts: [] });
  active.key = null;
  settings();
});

describe("background-host alerts (#9206)", () => {
  it("raises a toast and a bell entry when a background host stays critical", () => {
    const listener = createHostMonitorAlertListener();
    diskSamples(listener, "s1", 97);
    expect(messages()).toEqual(["error:build-box-01: disk 97% full"]);
    expect(useHostMonitorAlerts.getState().hosts.map((h) => h.key)).toEqual(["s1"]);
    // Once per episode.
    diskSamples(listener, "s1", 98);
    expect(messages()).toHaveLength(1);
  });

  it("offers the link Show, not an action (#9226)", () => {
    const listener = createHostMonitorAlertListener();
    diskSamples(listener, "s1", 97);
    const [entry] = getToastHistory().entries;
    expect(entry.action).toBeUndefined();
    expect(entry.link?.label).toBe("Show");
    expect(entry.link?.testId).toBe("host-alert-show");
  });

  it("raises a toast and a bell entry when a background host goes offline", () => {
    const listener = createHostMonitorAlertListener();
    listener(view("s1", { status: "offline" }));
    // A warning, as the status-bar chip's dot and menu line show it (#9342).
    expect(messages()).toEqual(["warning:build-box-01: host monitoring is offline"]);
  });

  it("says when the host recovers", () => {
    const listener = createHostMonitorAlertListener();
    listener(view("s1", { status: "offline" }));
    listener(view("s1", { sampleCount: 9 }));
    expect(messages()[0]).toBe("success:build-box-01 is back to normal");
    expect(useHostMonitorAlerts.getState().hosts).toEqual([]);
  });

  it("does not toast the host in front, whose chips are already red", () => {
    active.key = "s1";
    const listener = createHostMonitorAlertListener();
    diskSamples(listener, "s1", 97);
    expect(messages()).toEqual([]);
    expect(useHostMonitorAlerts.getState().hosts).toHaveLength(1);
  });

  it("follows a custom critical threshold", () => {
    settings({ monitoringWarnPercent: 70, monitoringCriticalPercent: 80 });
    const listener = createHostMonitorAlertListener();
    diskSamples(listener, "s1", 85);
    expect(messages()).toEqual(["error:build-box-01: disk 85% full"]);
  });

  it("names each of two tabs on one machine apart (#9342)", () => {
    const listener = createHostMonitorAlertListener(() => null);
    const deploy = view("s1", { status: "offline" }).monitors.s1;
    const ops = { ...deploy, key: "s2", monitorSessionId: "s2", host: "ops@build-box-01" };
    listener({ monitors: { s1: deploy, s2: ops }, statsCache: {} } as SystemMonitorsView);
    expect(messages().sort()).toEqual([
      "warning:deploy@build-box-01: host monitoring is offline",
      "warning:ops@build-box-01: host monitoring is offline",
    ]);
  });

  it("adds the tab title when two tabs share user and machine (#9342)", () => {
    const titles: Record<string, string> = { s1: "Logs", s2: "Deploy shell" };
    const listener = createHostMonitorAlertListener((key) => titles[key]);
    const first = view("s1", { status: "offline" }).monitors.s1;
    const second = { ...first, key: "s2", monitorSessionId: "s2" };
    listener({ monitors: { s1: first, s2: second }, statsCache: {} } as SystemMonitorsView);
    expect(messages().sort()).toEqual([
      "warning:Deploy shell (deploy@build-box-01): host monitoring is offline",
      "warning:Logs (deploy@build-box-01): host monitoring is offline",
    ]);
  });

  it("stays quiet when alerts are off in Settings", () => {
    settings({ monitoringHostAlerts: false });
    const listener = createHostMonitorAlertListener();
    listener(view("s1", { status: "offline" }));
    expect(messages()).toEqual([]);
  });
});
