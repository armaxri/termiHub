/**
 * The palette offers "Leave workspace: <name>" while a workspace is active
 * (#8543), the same action as the active row's menu and the status-bar menu,
 * and lists nothing while none is.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
}));

import { buildCommands } from "./commands";
import { clearOverrides } from "./keybindings";
import { useAppStore } from "@/store/appStore";
import { setActiveWorkspaceLocal } from "@/services/workspaceSettings";
import { LEAVE_WORKSPACE_ICON } from "@/components/WorkspaceSidebar/LeaveWorkspaceMenuItem";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";

setupSettingsRegion();

const byId = (id: string) => buildCommands().find((c) => c.id === id);

describe("the palette leaves the active workspace (#8543)", () => {
  beforeEach(() => {
    clearOverrides();
    useAppStore.setState({ ...useAppStore.getInitialState() });
  });

  afterEach(() => setActiveWorkspaceLocal(null));

  it("is not listed while no workspace is active", () => {
    expect(byId("leave-workspace")).toBeUndefined();
  });

  it("names the active workspace and leaves it", () => {
    const leaveWorkspace = vi.fn(() => Promise.resolve());
    useAppStore.setState({ leaveWorkspace });
    setActiveWorkspaceLocal({ id: "ws-1", name: "sshtest", settings: { theme: "light" } });
    const command = byId("leave-workspace")!;
    expect(command.label).toBe("Leave workspace: sshtest");
    expect(command.icon).toBe(LEAVE_WORKSPACE_ICON);
    expect(command.aliases).toContain("Close workspace");
    expect(command.available).toBe(true);
    command.run();
    expect(leaveWorkspace).toHaveBeenCalledTimes(1);
  });

  it("follows the store's name before the backend broadcast arrives", () => {
    useAppStore.setState({ activeWorkspaceName: "sshtest" });
    expect(byId("leave-workspace")?.label).toBe("Leave workspace: sshtest");
  });
});
