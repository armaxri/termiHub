/**
 * #8406: Settings ▸ Schedules says what is blocked as a warning, with the
 * warning glyph and the reason, never by its colour alone (WCAG 1.4.1).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { ScheduleView } from "@/types/schedule";
import { SchedulesSettings } from "./SchedulesSettings";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

const trouble = vi.hoisted(() => ({
  blockedSchedules: [{ name: "Nightly backup", reason: "its connections were deleted" }],
  concern: "",
}));
vi.mock("@/components/Schedules/useScheduleTrouble", () => ({
  useScheduleTrouble: () => ({
    on: [{ id: "s1" } as ScheduleView],
    blocked: trouble.blockedSchedules.length,
    blockedSchedules: trouble.blockedSchedules,
    concern: trouble.concern,
  }),
}));

describe("SchedulesSettings trouble line (#8406)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const query = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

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

  it("is a warning with its glyph, naming the schedule and why it is blocked", () => {
    act(() => root.render(<SchedulesSettings />));
    const line = query("schedules-settings-trouble")!;
    expect(line.getAttribute("data-kind")).toBe("warning");
    expect(line.querySelector("svg.ui-inline-status__icon")).not.toBeNull();
    expect(line.textContent).toBe('"Nightly backup" is blocked: its connections were deleted.');
    expect(query("schedules-settings-open")?.textContent).toBe("Fix in automations");
  });

  it("adds the last runs that need a look after the reason", () => {
    trouble.concern = "1 failed";
    try {
      act(() => root.render(<SchedulesSettings />));
      expect(query("schedules-settings-trouble")?.textContent).toBe(
        '"Nightly backup" is blocked: its connections were deleted · 1 failed.'
      );
    } finally {
      trouble.concern = "";
    }
  });
});
