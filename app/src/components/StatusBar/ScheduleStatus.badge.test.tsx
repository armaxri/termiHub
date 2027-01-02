/**
 * #6415, #6421: a blocked schedule says so first, so its short form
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

const trouble = vi.hoisted(() => ({ on: 1, blocked: 1, concern: "" }));
vi.mock("@/components/Schedules/useScheduleTrouble", () => ({
  useScheduleTrouble: () => ({
    on: Array.from({ length: trouble.on }, (_, i) => ({ id: `s${i}` }) as ScheduleView),
    blocked: trouble.blocked,
    blockedSchedules: Array.from({ length: trouble.blocked }, (_, i) => ({
      id: `s${i}`,
      name: `s${i}`,
      reason: "its automation was deleted",
    })),
    concern: trouble.concern,
    concerns: [],
    next: null,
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
    Object.assign(trouble, { on: 1, blocked: 1, concern: "" });
  });

  it("leads with the warning count, so the short form shows that count alone (#6421)", () => {
    act(() => root.render(withTooltip(<ScheduleStatus />)));
    // No "!" beside a number, which read as "1!".
    expect(pill().querySelector(".status-bar__warning-badge")).toBeNull();
    expect(pill().textContent).not.toContain("!");
    // The count is the warning count; the words are what its short form hides.
    expect(pill().querySelector(".status-bar__count")!.textContent).toBe("1");
    expect(pill().querySelector(".status-bar__label")!.textContent).toBe("schedule blocked");
  });

  it("counts the blocked schedules, not the ones on", () => {
    Object.assign(trouble, { on: 2, blocked: 2 });
    act(() => root.render(withTooltip(<ScheduleStatus />)));
    expect(pill().querySelector(".status-bar__count")!.textContent).toBe("2");
    expect(pill().getAttribute("aria-label")).toMatch(/^2 schedules blocked\. /u);
  });

  it("counts each schedule once: 1 of 1 blocked reads as one schedule (#8539)", () => {
    act(() => root.render(withTooltip(<ScheduleStatus />)));
    expect(pill().textContent).toBe("1 schedule blocked");
    expect(pill().textContent).not.toMatch(/\bon\b/u);
  });

  it("names a blocked schedule among others as 1 of 3 (#8539)", () => {
    Object.assign(trouble, { on: 3, blocked: 1 });
    act(() => root.render(withTooltip(<ScheduleStatus />)));
    expect(pill().textContent).toBe("1 of 3 schedules blocked");
    expect(pill().querySelector(".status-bar__count")!.textContent).toBe("1");
  });

  it("names the warning first for a screen reader and in the tooltip", () => {
    act(() => root.render(withTooltip(<ScheduleStatus />)));
    expect(pill().getAttribute("aria-label")).toMatch(/^1 schedule blocked\. /u);
  });
});
