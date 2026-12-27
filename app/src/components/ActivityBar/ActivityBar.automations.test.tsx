/**
 * The Automations activity-bar badge (#9496): runs that failed while the user
 * was elsewhere and schedules that are on but blocked put the same count badge
 * on the Automations button as failures do on Connections and Services, and on
 * "More views" when the button moved there.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { useAutomationSections } from "@/components/AutomationSidebar/automationSections";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import type { ScheduleView } from "@/types/schedule";
import { withTooltip } from "@/test/tooltip";
import { ActivityBar } from "./ActivityBar";

vi.mock("@/components/OpenConnections/OpenConnectionsModal", () => ({
  OpenConnectionsModal: () => null,
}));
vi.mock("@/hooks/useAppInfo", () => ({
  useAppInfo: () => null,
  loadAppInfo: vi.fn(),
}));

const trouble = vi.hoisted(() => ({ blocked: 0 }));
vi.mock("@/components/Schedules/useScheduleTrouble", () => ({
  useScheduleTrouble: () => ({
    on: [],
    blocked: trouble.blocked,
    blockedSchedules: [],
    concern: "",
    concerns: [],
    next: null,
  }),
}));

/** ISO time `minutes` from now: after this session started when positive. */
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const run = (id: string, status: AutomationRun["status"], endedAt: string) =>
  ({ id, automationId: "a", automationName: "Backup", status, endedAt }) as AutomationRun;

const scheduleThatFailedToStart = (when: string) =>
  ({
    id: "s1",
    name: "Nightly",
    enabled: true,
    action: { kind: "automation", automationId: "a" },
    history: [{ at: when, outcome: "failed", message: "no target" }],
  }) as unknown as ScheduleView;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
  useAutomationSections.setState(useAutomationSections.getInitialState());
  trouble.blocked = 0;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const el = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const button = () => el("activity-bar-automations")!;
const badge = () => el("activity-bar-badge-automations");

function render(): void {
  act(() => root.render(withTooltip(<ActivityBar />)));
}

describe("Automations activity-bar badge (#9496)", () => {
  it("has no badge with nothing failed or blocked", () => {
    useAppStore.setState({ automationRuns: [run("r1", "completed", inMinutes(1))] });
    render();
    expect(badge()).toBeNull();
    expect(button().getAttribute("aria-label")).toBe("Automations");
  });

  it("counts the failed runs and missed times in red, with the failure mark", () => {
    useAppStore.setState({
      automationRuns: [run("r1", "failed", inMinutes(2)), run("r2", "cancelled", inMinutes(1))],
      schedules: [scheduleThatFailedToStart(inMinutes(3))],
    });
    render();
    expect(badge()!.textContent).toBe("2");
    expect(badge()!.dataset.tone).toBe("error");
    expect(badge()!.querySelector(".attention-mark")!.getAttribute("data-icon")).toBe("failure");
    expect(button().getAttribute("aria-label")).toBe("Automations, 2 runs failed");
  });

  it("counts blocked schedules in amber, with the notice mark", () => {
    trouble.blocked = 1;
    render();
    expect(badge()!.textContent).toBe("1");
    expect(badge()!.dataset.tone).toBe("notice");
    expect(badge()!.querySelector(".attention-mark")!.getAttribute("data-icon")).toBe("warning");
    expect(button().getAttribute("aria-label")).toBe("Automations, 1 schedule blocked");
  });

  it("says both, red, when a run failed and a schedule is blocked", () => {
    trouble.blocked = 1;
    useAppStore.setState({ automationRuns: [run("r1", "failed", inMinutes(1))] });
    render();
    expect(badge()!.textContent).toBe("2");
    expect(badge()!.dataset.tone).toBe("error");
    expect(button().getAttribute("aria-label")).toBe(
      "Automations, 1 run failed, 1 schedule blocked"
    );
  });

  it("leaves out a blocked schedule under the global pause", () => {
    trouble.blocked = 1;
    useAppStore.setState({ schedulesPaused: true });
    render();
    expect(badge()).toBeNull();
  });

  it("never counts a failure from before this session", () => {
    useAppStore.setState({ automationRuns: [run("r1", "failed", "2020-01-01T00:00:00Z")] });
    render();
    expect(badge()).toBeNull();
  });

  it("hides while the view shows, and goes once the History was open", () => {
    useAppStore.setState({ automationRuns: [run("r1", "failed", inMinutes(1))] });
    render();
    expect(badge()).not.toBeNull();

    act(() => useAppStore.setState({ sidebarView: "automations" }));
    expect(badge()).toBeNull();
    act(() => useAppStore.setState({ sidebarView: "connections" }));
    // Not seen yet: the History was never open, so "1 new failure" still stands.
    expect(badge()!.textContent).toBe("1");

    // The History was open after the run: seen, as "N new failures" is.
    act(() => useAutomationSections.setState({ historySeenAt: inMinutes(5) }));
    expect(badge()).toBeNull();
    expect(button().getAttribute("aria-label")).toBe("Automations");

    // A run that fails after that counts again.
    act(() =>
      useAppStore.setState({
        automationRuns: [run("r2", "failed", inMinutes(10)), run("r1", "failed", inMinutes(1))],
      })
    );
    expect(badge()!.textContent).toBe("1");
  });

  it("counts as seen when the view is left with the History open (#9519)", () => {
    act(() => useAutomationSections.getState().setHistoryOpen(true));
    // A run that ended in this session, before the History was looked at.
    useAppStore.setState({ automationRuns: [run("r1", "failed", new Date().toISOString())] });
    render();
    expect(badge()!.textContent).toBe("1");

    // The History shows it, then the user goes elsewhere with it still open.
    act(() => useAppStore.setState({ sidebarView: "automations" }));
    act(() => useAppStore.setState({ sidebarView: "connections" }));
    expect(badge()).toBeNull();
    expect(useAutomationSections.getState().historySeenAt).not.toBeNull();
    act(() => useAutomationSections.getState().setHistoryOpen(false));
  });

  it("puts the count on More views when the button moved there", () => {
    let observed: { cb: ResizeObserverCallback; target: Element | null } | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          observed = { cb, target: null };
        }
        observe(target: Element) {
          observed!.target = target;
          observed!.cb(
            [{ target, contentRect: { width: 48, height: 200 } } as ResizeObserverEntry],
            this as unknown as ResizeObserver
          );
        }
        disconnect() {}
        unobserve() {}
      }
    );
    useAppStore.setState({ automationRuns: [run("r1", "failed", inMinutes(1))] });
    render();
    expect(button()).toBeNull();
    const more = el("activity-bar-more")!;
    expect(more.getAttribute("aria-label")).toMatch(/\(1 needs attention\)$/);
    expect(el("activity-bar-more-dot")!.getAttribute("data-icon")).toBe("failure");
  });
});
