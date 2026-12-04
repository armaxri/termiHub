/**
 * #6415, #6421: a schedule that will not run says so first, so its short form
 * is the warning colour and the warning count alone (no "1 !" that reads like
 * "1!"), and its accessible name says the whole state, not only what a click does.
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

  it("leads with the warning count, so the short form shows that count alone (#6421)", () => {
    act(() => root.render(withTooltip(<ScheduleStatus />)));
    // No "!" beside a number, which read as "1!".
    expect(pill().querySelector(".status-bar__warning-badge")).toBeNull();
    expect(pill().textContent).not.toContain("!");
    // The count is the warning count; the words are what its short form hides.
    expect(pill().querySelector(".status-bar__count")!.textContent).toBe("1");
    expect(pill().querySelector(".status-bar__label")!.textContent).toBe(
      "schedule will not run · 1 on"
    );
  });

  it("counts the schedules that will not run, not the ones on", () => {
    trouble.blocked = 2;
    try {
      act(() => root.render(withTooltip(<ScheduleStatus />)));
      expect(pill().querySelector(".status-bar__count")!.textContent).toBe("2");
      expect(pill().getAttribute("aria-label")).toMatch(/^2 schedules will not run\b/u);
    } finally {
      trouble.blocked = 1;
    }
  });

  it("names the warning first for a screen reader and in the tooltip", () => {
    act(() => root.render(withTooltip(<ScheduleStatus />)));
    expect(pill().getAttribute("aria-label")).toMatch(/^1 schedule will not run · 1 on\. /u);
  });
});
