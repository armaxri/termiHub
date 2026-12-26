/**
 * #8957: deleting a saved connection names the workspaces that open it — their
 * tabs then show as a deleted connection's placeholder.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import { describeConnectionDelete } from "./connectionDeleteCopy";

const conn = (id: string): SavedConnection => ({
  id,
  name: id,
  folderId: null,
  config: { type: "ssh", config: { host: `${id}.example` } },
});
const connections = [conn("prod-db"), conn("build")];

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
});

describe("describeConnectionDelete — workspaces that open the connection (#8957)", () => {
  it("names the one workspace that opens it and always asks", () => {
    useAppStore.setState({
      workspaces: [
        { id: "w1", name: "Release night", connectionCount: 2, connectionRefs: ["prod-db"] },
        { id: "w2", name: "Daily", connectionCount: 1, connectionRefs: ["build"] },
      ],
    });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect(d.details).toContain("Workspace “Release night” opens it.");
    expect((d.details ?? []).join(" ")).not.toContain("Daily");
    expect(d.alwaysAsk).toBe(true);
  });

  it("names several workspaces for a bulk delete", () => {
    useAppStore.setState({
      workspaces: [
        { id: "w1", name: "Release night", connectionCount: 1, connectionRefs: ["prod-db"] },
        { id: "w2", name: "Daily", connectionCount: 1, connectionRefs: ["build"] },
      ],
    });
    const d = describeConnectionDelete(connections, ["prod-db", "build"]);
    expect(d.details).toContain("Workspaces “Release night” and “Daily” open them.");
  });

  it("says nothing about workspaces when none opens it", () => {
    useAppStore.setState({
      workspaces: [{ id: "w1", name: "Empty", connectionCount: 0 }],
    });
    const d = describeConnectionDelete(connections, ["prod-db"]);
    expect((d.details ?? []).join(" ")).not.toContain("Workspace");
    expect(d.alwaysAsk).toBe(false);
  });
});
