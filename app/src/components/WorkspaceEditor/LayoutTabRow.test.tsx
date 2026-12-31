/**
 * #8544: the layout designer draws each tab like the tab it opens (its kind's
 * or connection's glyph, the connection's name) and marks a tab whose
 * connection was deleted and one an import holds.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";
import { importedCommandKey } from "@/services/workspaceImportTrust";
import type { SavedConnection } from "@/types/connection";
import type { WorkspaceLayoutNode, WorkspaceTabDef } from "@/types/workspace";
import { LayoutDesigner } from "./LayoutDesigner";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }));

setupSettingsRegion();

const BUILD_BOX = {
  id: "Work/Build Box",
  name: "Build Box",
  folderId: null,
  config: { type: "ssh", config: { host: "build", port: 22, username: "me" } },
} as unknown as SavedConnection;

function leaf(...tabs: WorkspaceTabDef[]): WorkspaceLayoutNode {
  return { type: "leaf", tabs };
}

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(layout: WorkspaceLayoutNode) {
  act(() => {
    root.render(withTooltip(<LayoutDesigner layout={layout} onChange={vi.fn()} />));
  });
}

/** Waits for the held-tab check, whose sha256 keys resolve off the main thread. */
async function until(assertion: () => void, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5);
    });
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
  }
}

describe("LayoutTabRow (#8544)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setConnectionsViewForTest({ folders: [], connections: [BUILD_BOX] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setConnectionsViewForTest({ folders: [], connections: [] });
    vi.useRealTimers();
  });

  it("draws a connection tab's type glyph and its connection's name", () => {
    render(leaf({ connectionRef: "Work/Build Box", title: "build" }));
    expect(q("layout-tab-0-0-glyph")?.getAttribute("data-icon")).toBe("square-terminal");
    expect(container.querySelector(".layout-tab__name")?.textContent).toBe("build");
    expect(container.querySelector(".layout-tab__detail")?.textContent).toBe("Build Box");
    expect(q("layout-tab-0-0-gone")).toBeNull();
  });

  it("leaves out the connection's name when the title already says it", () => {
    render(leaf({ connectionRef: "Work/Build Box" }));
    expect(container.querySelector(".layout-tab__name")?.textContent).toBe("Build Box");
    expect(container.querySelector(".layout-tab__detail")).toBeNull();
  });

  it("draws an editor tab's file glyph, not a connection's", () => {
    render(leaf({ kind: "editor", title: "notes.md", editor: { filePath: "/tmp/notes.md" } }));
    const glyph = q("layout-tab-0-0-glyph");
    expect(glyph?.getAttribute("class")).toMatch(/lucide-file-pen|lucide-file-edit/);
  });

  it("marks a tab whose connection was deleted", () => {
    render(leaf({ connectionRef: "Gone/old db", title: "old db" }));
    const mark = q("layout-tab-0-0-gone");
    expect(mark).not.toBeNull();
    // The mark says what the reason line under the row says (#9947).
    expect(mark?.getAttribute("aria-label")).toBe(
      "Connection “old db” was deleted. This tab won't open."
    );
    expect(mark?.className).toContain("tree-row-mark--warning");
  });

  it("marks a held imported tab with the Blocked mark", async () => {
    render(leaf({ title: "Build", pendingInitialCommand: "make deploy" }));
    await until(() => expect(q("layout-tab-0-0-held")).not.toBeNull());
    expect(q("layout-tab-0-0-held")?.getAttribute("aria-label")).toMatch(/^Blocked · Needs/);
  });

  it("does not mark an imported tab already confirmed on this machine", async () => {
    seedSettings({ workspaceImportAllowlist: [await importedCommandKey("make deploy")] });
    render(
      leaf(
        { title: "Build", pendingInitialCommand: "make deploy" },
        { title: "Other", pendingInitialCommand: "rm -rf build" }
      )
    );
    // Once the unconfirmed one is marked, the check has run for both.
    await until(() => expect(q("layout-tab-0-1-held")).not.toBeNull());
    expect(q("layout-tab-0-0-held")).toBeNull();
    seedSettings({ workspaceImportAllowlist: [] });
  });

  it("names split directions in plain words and gives Remove panel its own glyph", () => {
    render({
      type: "split",
      direction: "horizontal",
      children: [
        leaf({ connectionRef: "Work/Build Box" }),
        { type: "split", direction: "vertical", children: [leaf(), leaf()] },
      ],
    });
    const labels = [...container.querySelectorAll(".layout-split-container__label")].map(
      (el) => el.textContent
    );
    expect(labels).toEqual(["Side by side", "Stacked"]);
    const removePanel = q("layout-remove-leaf-0");
    expect(removePanel?.getAttribute("aria-label")).toBe("Remove panel and its tabs");
    expect(q("layout-remove-leaf-1")?.getAttribute("aria-label")).toBe("Remove panel");
    const panelGlyph = removePanel?.querySelector("svg")?.getAttribute("class");
    const tabGlyph = q("layout-remove-tab-0-0")?.querySelector("svg")?.getAttribute("class");
    expect(panelGlyph).not.toBe(tabGlyph);
  });
});
