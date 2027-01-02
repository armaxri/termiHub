/**
 * #8406: the trouble hook names the blocked schedules and why, from the same
 * short reason the sidebar's row shows, so Settings can say it.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { ScheduleView } from "@/types/schedule";
import { useScheduleTrouble, type ScheduleTrouble } from "./useScheduleTrouble";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

vi.mock("./useScheduleLabels", () => ({
  useScheduleLabels: () => ({
    automations: [{ id: "m-1" }],
    connections: [{ id: "c1" }],
    blockedShort: (s: ScheduleView) => (s.id === "gone" ? "its connections were deleted" : null),
    targets: () => ({ label: "Build Box", hosts: ["Build Box"], gone: null }),
  }),
}));

function schedule(id: string, name: string, enabled = true): ScheduleView {
  return { id, name, enabled, lastResult: null } as unknown as ScheduleView;
}

afterEach(() => useAppStore.setState(useAppStore.getInitialState()));

describe("useScheduleTrouble (#8406)", () => {
  it("lists the blocked schedules that are on, with their reason", () => {
    useAppStore.setState({
      schedules: [
        schedule("ok", "Health"),
        schedule("gone", "Nightly backup"),
        { ...schedule("gone", "Off one", false) },
      ],
    } as never);
    let seen: ScheduleTrouble | null = null;
    function Probe() {
      seen = useScheduleTrouble();
      return null;
    }
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(<Probe />));
    expect(seen!.blocked).toBe(1);
    expect(seen!.blockedSchedules).toEqual([
      { id: "gone", name: "Nightly backup", reason: "its connections were deleted" },
    ]);
    act(() => root.unmount());
  });
});
