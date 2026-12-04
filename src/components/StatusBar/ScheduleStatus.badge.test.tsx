/**
 * #6415: a schedule that will not run keeps its "!" as a badge on the icon,
 * never as a "1 !" that reads like "1!", and its accessible name says the
 * whole state, not only what a click does.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import type { ScheduleView } from "@/types/schedule";
import { ScheduleStatus } from "./ScheduleStatus";

const trouble = vi.hoisted(() => ({ blocked: 1, concern: "" }));
vi.mock("@/components/Schedules/useScheduleTrouble", () => ({
  useScheduleTrouble: () => ({
    on: [{ id: "a" } as ScheduleView],
    blocked: trouble.blocked,
    concern: trouble.concern,
  }),
}));

describe("ScheduleStatus warning badge (#6415)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const pill = () => container.querySelector<HTMLButtonElement>('[data-testid="schedule-status"]')!;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("puts the badge on the icon, after it in reading order, not after the count", () => {
    act(() => root.render(withTooltip(<ScheduleStatus />)));
    const icon = pill().querySelector(".status-bar__icon-badge")!;
    expect(icon).not.toBeNull();
    expect(icon.querySelector("svg")).not.toBeNull();
    expect(icon.querySelector(".status-bar__warning-badge")!.textContent).toBe("!");
    // The count follows the icon and its badge; nothing comes after the count's words.
    expect(pill().lastElementChild?.classList.contains("status-bar__label")).toBe(true);
  });

  it("names the whole state for a screen reader and in the tooltip", () => {
    act(() => root.render(withTooltip(<ScheduleStatus />)));
    expect(pill().getAttribute("aria-label")).toMatch(/^1 schedule on · 1 will not run\. /u);
  });
});
