/**
 * Schedules header at narrow sidebar widths (#4709, #8192): the "Pause all"
 * label must never wrap and the "+" must never clip. Below the compact width
 * Pause all moves into the header's one "…" (it never turns icon-only); the
 * "+" keeps its accessible name.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { openMenu } from "@/test/automationRowMenu";
import { checkA11y } from "@/test/axe";
import { installResizeObserverMock, type ResizeObserverMock } from "@/test/resizeObserver";
import {
  SchedulesSection,
  SCHEDULES_HEADER_COMPACT_WIDTH,
  SCHEDULES_HEADER_PAUSED_COMPACT_WIDTH,
} from "./SchedulesSection";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
let ro: ResizeObserverMock;

const query = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function render() {
  act(() => {
    useAppStore.setState({
      schedules: [],
      // Nothing to pause without a schedule; a pause left on shows.
      schedulesPaused: true,
      setSchedulesPaused: vi.fn(() => Promise.resolve()),
      openScheduleEditor: vi.fn(),
    } as never);
  });
  await act(async () => root.render(withTooltip(<SchedulesSection />)));
  await flushAsync();
}

function header(): HTMLElement {
  return query("schedules-header") as HTMLElement;
}

describe("SchedulesSection header at narrow widths (#4709)", () => {
  beforeEach(() => {
    ro = installResizeObserverMock();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    ro.restore();
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("shows the Pause all label when there is room", async () => {
    await render();
    ro.resize(SCHEDULES_HEADER_PAUSED_COMPACT_WIDTH + 40);
    expect(header().textContent).toContain("Resume");
    expect(header().textContent).toContain("Paused");
    expect(query("schedules-pause-toggle")).not.toBeNull();
    expect(query("schedules-new-btn")).not.toBeNull();
  });

  it(`moves Resume into the "…" before the paused title is cut (#8162, #8192)`, async () => {
    await render();
    // Room for "Pause all" beside "Schedules (n)", not for "Resume" beside
    // "Schedules · Paused": the action folds first, the state shows whole.
    ro.resize(SCHEDULES_HEADER_COMPACT_WIDTH + 20);
    expect(header().textContent).not.toContain("Resume");
    expect(header().textContent).toContain("Paused");
    expect(query("schedules-pause-toggle")).toBeNull();
    expect(query("schedules-header-overflow")).not.toBeNull();
  });

  it(`keeps Resume reachable from the "…" at the minimum width`, async () => {
    await render();
    // 200px sidebar minus the header's horizontal padding.
    ro.resize(184);
    expect(header().textContent).not.toContain("Resume");
    const add = query("schedules-new-btn");
    expect(add?.getAttribute("aria-label")).toBe("New schedule");
    const more = query("schedules-header-overflow") as HTMLElement;
    expect(more.getAttribute("aria-label")).toBe("More schedules actions");
    // The "…" sits at the right edge, after the New plus.
    expect(add!.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // No icon-only control in the header but the New plus and the "…".
    const iconOnly = Array.from(header().querySelectorAll<HTMLButtonElement>("button"))
      .filter((b) => !b.closest(".ui-toolbar__measure"))
      .filter((b) => (b.textContent ?? "").trim() === "")
      .map((b) => b.getAttribute("data-testid"));
    expect(iconOnly).toEqual(["schedules-new-btn", "schedules-header-overflow"]);
    openMenu("schedules-header-overflow");
    const item = query("schedules-pause-toggle")!;
    expect(item.textContent).toBe("Resume all schedules");
    await act(async () => item.click());
    await flushAsync();
    expect(useAppStore.getState().setSchedulesPaused).toHaveBeenCalledWith(false);
    expect(await checkA11y(container)).toHaveNoViolations();
  });

  it("never lets the header controls wrap or shrink", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../Sidebar/SidebarSectionHeader.css"),
      "utf8"
    );
    const actions = /\.sidebar-section-header__actions\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(actions).toMatch(/flex-shrink:\s*0/);
    expect(actions).toMatch(/white-space:\s*nowrap/);
    const title = /\.sidebar-section-header__title\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(title).toMatch(/min-width:\s*0/);
  });
});
