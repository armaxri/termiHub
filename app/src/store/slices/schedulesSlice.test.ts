import { describe, it, expect, vi, beforeEach } from "vitest";

import type { ScheduleView, SchedulerState } from "@/types/schedule";

const api = vi.hoisted(() => ({
  listSchedules: vi.fn(),
  saveSchedule: vi.fn(),
  deleteSchedule: vi.fn(),
  setScheduleEnabled: vi.fn(),
  setSchedulesPaused: vi.fn(),
  clearScheduleHistory: vi.fn(),
  reorderSchedules: vi.fn(),
  runScheduleNow: vi.fn(),
}));
vi.mock("@/services/scheduleApi", () => api);

import { useAppStore } from "../appStore";

function view(id: string, over: Partial<ScheduleView> = {}): ScheduleView {
  return {
    id,
    name: id,
    action: { kind: "automation", automationId: "wf" },
    targets: { kind: "connections", connectionIds: ["c"] },
    rule: { kind: "daily", time: "09:00" },
    missedRuns: "skip",
    enabled: false,
    running: false,
    createdAt: "",
    updatedAt: "",
    ...over,
  };
}

describe("schedulesSlice", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    Object.values(api).forEach((f) => f.mockReset());
  });

  it("loads the backend state", async () => {
    const state: SchedulerState = { paused: true, schedules: [view("a")] };
    api.listSchedules.mockResolvedValue(state);
    await useAppStore.getState().loadSchedules();
    expect(useAppStore.getState().schedules).toEqual(state.schedules);
    expect(useAppStore.getState().schedulesPaused).toBe(true);
  });

  it("a failed load keeps the current list", async () => {
    useAppStore.setState({ schedules: [view("a")] });
    api.listSchedules.mockRejectedValue(new Error("boom"));
    await useAppStore.getState().loadSchedules();
    expect(useAppStore.getState().schedules).toHaveLength(1);
  });

  it("says when its first load has finished, also a failed one (#6350)", async () => {
    expect(useAppStore.getState().schedulesLoaded).toBe(false);
    api.listSchedules.mockRejectedValue(new Error("boom"));
    await useAppStore.getState().loadSchedules();
    expect(useAppStore.getState().schedulesLoaded).toBe(true);
  });

  it("adopts saved and enabled views, appending new ones", async () => {
    useAppStore.setState({ schedules: [view("a")] });
    api.saveSchedule.mockResolvedValue(view("b"));
    await useAppStore.getState().saveSchedule({
      id: "b",
      name: "b",
      action: { kind: "automation", automationId: "wf" },
      targets: { kind: "connections", connectionIds: ["c"] },
      rule: { kind: "daily", time: "09:00" },
      missedRuns: "skip",
    });
    api.setScheduleEnabled.mockResolvedValue(view("a", { enabled: true }));
    await useAppStore.getState().setScheduleEnabled("a", true, true);
    expect(api.setScheduleEnabled).toHaveBeenCalledWith("a", true, true);
    expect(useAppStore.getState().schedules.map((s) => [s.id, s.enabled])).toEqual([
      ["a", true],
      ["b", false],
    ]);
  });

  it("deletes and pauses through the backend", async () => {
    useAppStore.setState({ schedules: [view("a"), view("b")] });
    api.deleteSchedule.mockResolvedValue(undefined);
    await useAppStore.getState().deleteSchedule("a");
    expect(useAppStore.getState().schedules.map((s) => s.id)).toEqual(["b"]);
    api.setSchedulesPaused.mockResolvedValue({ paused: true, schedules: [view("b")] });
    await useAppStore.getState().setSchedulesPaused(true);
    expect(useAppStore.getState().schedulesPaused).toBe(true);
  });

  it("clears the history of only the named schedules and keeps their last result", async () => {
    const failed = { at: "2026-12-01T09:00:00Z", outcome: "failed" as const, message: "boom" };
    const done = { at: "2026-12-02T09:00:00Z", outcome: "completed" as const };
    useAppStore.setState({
      schedules: [
        view("a", { lastResult: done, history: [done, failed] }),
        view("b", { lastResult: failed, history: [failed] }),
        view("c", { lastResult: done, history: [done] }),
      ],
    });
    api.clearScheduleHistory.mockResolvedValue(undefined);
    await useAppStore.getState().clearScheduleHistory(["a", "c"]);
    expect(api.clearScheduleHistory).toHaveBeenCalledWith(["a", "c"]);
    const byId = Object.fromEntries(useAppStore.getState().schedules.map((s) => [s.id, s]));
    expect(byId.a.history).toEqual([]);
    expect(byId.c.history).toEqual([]);
    expect(byId.b.history).toEqual([failed]);
    expect(byId.a.lastResult).toEqual(done);
  });

  it("keeps the history when the backend refuses to clear it", async () => {
    const failed = { at: "2026-12-01T09:00:00Z", outcome: "failed" as const };
    useAppStore.setState({ schedules: [view("a", { history: [failed] })] });
    api.clearScheduleHistory.mockRejectedValue(new Error("disk full"));
    await expect(useAppStore.getState().clearScheduleHistory(["a"])).rejects.toThrow("disk full");
    expect(useAppStore.getState().schedules[0].history).toEqual([failed]);
  });

  it("opens the editor with a minted draft id, or the edited schedule's id", () => {
    useAppStore
      .getState()
      .openScheduleEditor({ action: { kind: "automation", automationId: "m" } });
    const draft = useAppStore.getState().scheduleEditor;
    expect(draft?.action).toEqual({ kind: "automation", automationId: "m" });
    expect(draft?.draftId).toMatch(/schedule/);
    useAppStore.getState().openScheduleEditor({ scheduleId: "a" });
    expect(useAppStore.getState().scheduleEditor?.draftId).toBe("a");
    useAppStore.getState().closeScheduleEditor();
    expect(useAppStore.getState().scheduleEditor).toBeNull();
  });

  it("runs a schedule now through the backend and reloads to show it running (#9551)", async () => {
    api.runScheduleNow.mockResolvedValue(undefined);
    api.listSchedules.mockResolvedValue({
      paused: false,
      schedules: [view("a", { running: true })],
    });
    await useAppStore.getState().runScheduleNow("a");
    expect(api.runScheduleNow).toHaveBeenCalledWith("a");
    expect(useAppStore.getState().schedules[0].running).toBe(true);
  });

  it("duplicates a schedule as “Copy of …” under a new id, right after it (#9551)", async () => {
    useAppStore.setState({
      schedules: [
        view("a", { enabled: true, confirmedAt: "x", description: "d", connectIfNeeded: true }),
        view("b"),
      ],
    });
    api.saveSchedule.mockImplementation((input: { id: string; name: string }) =>
      Promise.resolve(view(input.id, { name: input.name }))
    );
    api.reorderSchedules.mockResolvedValue(undefined);
    const copy = await useAppStore.getState().duplicateSchedule("a");
    const input = api.saveSchedule.mock.calls[0][0];
    expect(input.id).not.toBe("a");
    expect(input).toMatchObject({
      name: "Copy of a",
      description: "d",
      action: { kind: "automation", automationId: "wf" },
      targets: { kind: "connections", connectionIds: ["c"] },
      rule: { kind: "daily", time: "09:00" },
      missedRuns: "skip",
      connectIfNeeded: true,
    });
    // The backend stores the copy off and unconfirmed: its first switch-on asks again.
    expect(copy?.enabled).toBe(false);
    expect(copy?.confirmedAt).toBeUndefined();
    expect(useAppStore.getState().schedules.map((s) => s.id)).toEqual(["a", input.id, "b"]);
    expect(api.reorderSchedules).toHaveBeenCalledWith(["a", input.id, "b"]);
  });
  it("a reload that crosses the Duplicate's reorder keeps the copy next to its original", async () => {
    useAppStore.setState({ schedules: [view("a"), view("b")] });
    const copy = view("copy", { name: "Copy of a" });
    api.saveSchedule.mockResolvedValue(copy);
    // The backend has stored the copy (at the end) but not yet the new order.
    let storeOrder!: () => void;
    api.reorderSchedules.mockReturnValue(new Promise<void>((r) => (storeOrder = r)));
    api.listSchedules
      .mockResolvedValueOnce({ paused: false, schedules: [view("a"), view("b"), copy] })
      .mockResolvedValue({ paused: false, schedules: [view("a"), copy, view("b")] });

    const duplicated = useAppStore.getState().duplicateSchedule("a");
    await vi.waitFor(() => expect(api.reorderSchedules).toHaveBeenCalled());
    // A schedules-changed reload reads the list while the order is being stored.
    const reload = useAppStore.getState().loadSchedules();
    await vi.waitFor(() => expect(api.listSchedules).toHaveBeenCalledTimes(1));
    storeOrder();
    await Promise.all([duplicated, reload]);

    expect(api.listSchedules).toHaveBeenCalledTimes(2);
    expect(useAppStore.getState().schedules.map((s) => s.id)).toEqual(["a", "copy", "b"]);
  });

  it("a reload with no write crossing it reads the list once", async () => {
    api.listSchedules.mockResolvedValue({ paused: false, schedules: [view("a")] });
    await useAppStore.getState().loadSchedules();
    expect(api.listSchedules).toHaveBeenCalledTimes(1);
  });
});
