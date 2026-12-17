import { describe, it, expect, vi } from "vitest";
import type { WorkspaceSummary } from "@/types/workspace";
import { broadcastEntries, settingEntries, workspaceEntries } from "./paletteRootEntries";

describe("broadcastEntries (#3430)", () => {
  it("offers nothing, and asks for no count, while not broadcasting", () => {
    const count = vi.fn(() => 2);
    expect(broadcastEntries(false, count, 1)).toEqual([]);
    expect(count).not.toHaveBeenCalled();
  });

  it("names the connected terminals and why it cannot run", () => {
    expect(broadcastEntries(true, () => 1, 1)[0]).toMatchObject({
      label: "Run automation on broadcast group (1 terminal)…",
      available: true,
    });
    expect(broadcastEntries(true, () => 0, 1)[0]).toMatchObject({
      available: false,
      unavailableReason: "No connected terminals in the broadcast group",
    });
    expect(broadcastEntries(true, () => 3, 0)[0]).toMatchObject({
      label: "Run automation on broadcast group (3 terminals)…",
      available: false,
      unavailableReason: "No automations to run",
    });
  });
});

describe("workspaceEntries (#5530)", () => {
  it("finds a workspace by its verb phrase", () => {
    const ws = { id: "w1", name: "Lab" } as WorkspaceSummary;
    expect(workspaceEntries([ws])).toEqual([
      {
        kind: "workspace",
        key: "workspace:w1",
        label: "Lab",
        searchText: "Launch workspace: Lab",
        workspaceId: "w1",
      },
    ]);
  });
});

describe("settingEntries (#6675)", () => {
  it("keys every setting as a setting entry", () => {
    const entries = settingEntries(false);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => e.kind === "setting" && e.key.startsWith("setting:"))).toBe(true);
  });
});
