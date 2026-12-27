/** The Workspaces sidebar while a newer termiHub saved the workspaces (#9368). */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import type { RecoveryWarning } from "@/types/connection";
import { WorkspaceSidebar } from "./WorkspaceSidebar";

let container: HTMLDivElement;
let root: Root;
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(warnings: RecoveryWarning[]) {
  useAppStore.setState({ recoveryWarnings: warnings, workspaces: [] });
  act(() => root.render(withTooltip(<WorkspaceSidebar />)));
}

describe("WorkspaceSidebar with locked workspaces (#9368)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("shows the locked state and turns New workspace and Save current off", () => {
    render([{ fileName: "workspaces.json", message: "m", details: null, kind: "newerVersion" }]);
    expect(q("workspaces-locked")).not.toBeNull();
    // Their tooltip says why (lockedCreateReason), the toolbar's off rule (#9152).
    expect(q("workspace-new-btn")!.hasAttribute("disabled")).toBe(true);
    expect(q("workspace-save-current-btn")!.hasAttribute("disabled")).toBe(true);
  });

  it("leaves New workspace on while the workspaces are not locked", () => {
    render([]);
    expect(q("workspaces-locked")).toBeNull();
    const create = q("workspace-new-btn")!;
    expect(create.getAttribute("aria-disabled")).toBeNull();
    expect(create.hasAttribute("disabled")).toBe(false);
  });
});
