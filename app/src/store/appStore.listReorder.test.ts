/**
 * The user's order of automations, workspaces and schedules (#7906): a move
 * shows at once, stores the full id order through the list's reorder command,
 * and comes back undone (with a toast) when storing fails.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/services/automationApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/automationApi")>()),
  reorderAutomations: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/workspaceApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/workspaceApi")>()),
  reorderWorkspaces: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/scheduleApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/scheduleApi")>()),
  reorderSchedules: vi.fn(() => Promise.resolve()),
}));

import { useAppStore } from "./appStore";
import { toast } from "@/components/ui";
import { reorderAutomations } from "@/services/automationApi";
import { reorderWorkspaces } from "@/services/workspaceApi";
import { reorderSchedules } from "@/services/scheduleApi";
import type { Automation } from "@/types/generated/Automation";
import type { WorkspaceSummary } from "@/types/workspace";
import type { ScheduleView } from "@/types/schedule";

const automation = (id: string) =>
  ({ id, name: id, tags: [], steps: [], triggers: [] }) as unknown as Automation;
const workspace = (id: string) => ({ id, name: id }) as unknown as WorkspaceSummary;
const schedule = (id: string) => ({ id, name: id }) as unknown as ScheduleView;
const ids = (list: readonly { id: string }[]) => list.map((item) => item.id);

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({
    automations: ["a", "b", "c"].map(automation),
    workspaces: ["w1", "w2", "w3"].map(workspace),
    schedules: ["s1", "s2", "s3"].map(schedule),
  });
});

describe("list reorder in the store (#7906)", () => {
  it("moves an automation and stores the full order", async () => {
    await useAppStore.getState().reorderAutomations(0, 2);
    expect(ids(useAppStore.getState().automations)).toEqual(["b", "c", "a"]);
    expect(reorderAutomations).toHaveBeenCalledWith(["b", "c", "a"]);
  });

  it("moves a workspace and stores the full order", async () => {
    await useAppStore.getState().reorderWorkspaces(2, 0);
    expect(ids(useAppStore.getState().workspaces)).toEqual(["w3", "w1", "w2"]);
    expect(reorderWorkspaces).toHaveBeenCalledWith(["w3", "w1", "w2"]);
  });

  it("moves a schedule and stores the full order", async () => {
    await useAppStore.getState().reorderSchedules(1, 2);
    expect(ids(useAppStore.getState().schedules)).toEqual(["s1", "s3", "s2"]);
    expect(reorderSchedules).toHaveBeenCalledWith(["s1", "s3", "s2"]);
  });

  it("stores nothing for a move that changes nothing", async () => {
    await useAppStore.getState().reorderAutomations(1, 1);
    await useAppStore.getState().reorderAutomations(0, 9);
    expect(reorderAutomations).not.toHaveBeenCalled();
  });

  it("puts the old order back and says so when storing fails", async () => {
    vi.mocked(reorderAutomations).mockRejectedValueOnce(new Error("disk full"));
    const failure = vi.spyOn(toast, "failure");
    await useAppStore.getState().reorderAutomations(0, 1);
    expect(ids(useAppStore.getState().automations)).toEqual(["a", "b", "c"]);
    expect(failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't save the automation order" })
    );
  });
});
