import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import {
  getToastHistory,
  recordToast,
  resetToastHistory,
} from "@/components/ui/Toast/toastHistory";
import {
  automationSectionOpen,
  useAutomationSections,
} from "@/components/AutomationSidebar/automationSections";
import { DEFAULT_LAYOUT, LAYOUT_PRESETS } from "@/types/connection";
import type { ScheduleView } from "@/types/schedule";
import { openMenu } from "@/test/automationRowMenu";
import { HiddenStatusBarPill } from "./HiddenStatusBarPill";

setupSettingsRegion();

function schedule(id: string, enabled: boolean): ScheduleView {
  return {
    id,
    name: id,
    action: { kind: "automation", automationId: "wf" },
    targets: { kind: "connections", connectionIds: ["c"] },
    rule: { kind: "interval", everyMinutes: 5 },
    missedRuns: "skip",
    enabled,
    running: false,
    createdAt: "",
    updatedAt: "",
  };
}

describe("HiddenStatusBarPill (#9500)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const find = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const render = () => act(() => root.render(withTooltip(<HiddenStatusBarPill />)));
  const missFailure = () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    act(() => recordToast({ id: "f", kind: "error", message: "Couldn't connect" }));
  };

  beforeEach(() => {
    resetToastHistory();
    useAppStore.setState({ layoutConfig: { ...LAYOUT_PRESETS.zen } });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    resetToastHistory();
    useAppStore.setState(useAppStore.getInitialState());
    useAutomationSections.setState(useAutomationSections.getInitialState());
  });

  it("in Zen, shows a missed failure and an enabled schedule with the bar's own chips", () => {
    useAppStore.setState({ schedules: [schedule("a", true), schedule("b", false)] });
    missFailure();
    render();
    expect(find("status-bar-pill")).not.toBeNull();
    const bell = find("notification-bell");
    expect(bell?.getAttribute("aria-label")).toBe("Recent notifications, 1 missed — click to open");
    expect(bell?.getAttribute("data-missed-failures")).toBe("1");
    expect(find("schedule-status")?.textContent).toBe("1 schedule on");
  });

  it("opens Recent notifications and Schedules, the way the bar's chips do", () => {
    useAppStore.setState({ schedules: [schedule("a", true)] });
    missFailure();
    render();
    act(() => find("notification-bell")!.click());
    expect(getToastHistory().open).toBe(true);
    // The Schedules chip's menu, the bar's own (#10266): Show all schedules.
    openMenu("schedule-status");
    act(() => document.querySelector<HTMLElement>('[data-testid="schedule-status-open"]')!.click());
    expect(useAppStore.getState().sidebarView).toBe("automations");
    expect(automationSectionOpen("schedules")).toBe(true);
  });

  it("shows only the schedules when nothing was missed", () => {
    useAppStore.setState({ schedules: [schedule("a", true)] });
    render();
    expect(find("notification-bell")).toBeNull();
    expect(find("schedule-status")).not.toBeNull();
  });

  it("shows only the bell when no schedule is on", () => {
    missFailure();
    render();
    expect(find("notification-bell")).not.toBeNull();
    expect(find("schedule-status")).toBeNull();
  });

  it("renders nothing with nothing missed and no schedule on", () => {
    useAppStore.setState({ schedules: [schedule("a", false)] });
    render();
    expect(find("status-bar-pill")).toBeNull();
  });

  it("shows a running automation with the bar's own chip (#9552)", () => {
    useAppStore.setState({
      macroPlayback: { macroId: "keys", macroName: "Keys", tabId: "t", total: 10, played: 4 },
    });
    render();
    expect(find("status-bar-pill")).not.toBeNull();
    expect(find("notification-bell")).toBeNull();
    expect(find("schedule-status")).toBeNull();
    expect(find("automation-run-status")?.textContent).toBe("1 automation running · 40 % typed");
  });

  it("renders nothing while the status bar is shown: the bar carries both", () => {
    useAppStore.setState({
      layoutConfig: { ...DEFAULT_LAYOUT },
      schedules: [schedule("a", true)],
    });
    missFailure();
    render();
    expect(find("status-bar-pill")).toBeNull();
  });
});
