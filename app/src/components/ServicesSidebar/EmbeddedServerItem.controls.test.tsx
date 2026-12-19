/**
 * Run controls and marks on file-server rows (#5852, #8114): Start / Stop is
 * the row's one hover action beside the "…"; its one mark names its state.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl: vi.fn(() => Promise.resolve()) }));

import { EmbeddedServerItem } from "./EmbeddedServerItem";
import { NO_CONTEXT } from "@/test/serviceContext";
import { TooltipProvider } from "@/components/ui";
import type { EmbeddedServerConfig, ServerState, ServerStatus } from "@/types/embeddedServer";

const config: EmbeddedServerConfig = {
  id: "srv-1",
  name: "Docs share",
  serverType: "http",
  rootDirectory: "/srv/docs",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: false,
};

let container: HTMLDivElement;
let root: Root;

function render(status?: ServerStatus) {
  const state = status ? ({ serverId: "srv-1", status, error: "boom" } as ServerState) : undefined;
  act(() => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <EmbeddedServerItem
          config={config}
          state={state}
          onStart={vi.fn()}
          onRestart={vi.fn()}
          context={NO_CONTEXT}
          onStop={vi.fn()}
          onEdit={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          onUsePort={vi.fn()}
        />
      </TooltipProvider>
    );
  });
}

const q = (sel: string) => container.querySelector<HTMLElement>(sel);
const runLabels = () =>
  Array.from(container.querySelectorAll(".connection-tree__connect[aria-label]")).map((b) =>
    b.getAttribute("aria-label")
  );
const marks = () =>
  Array.from(container.querySelectorAll(".tree-row-mark")).map((m) => m.getAttribute("aria-label"));

describe("EmbeddedServerItem — run control and its one mark (#5852, #8114)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each<[ServerStatus | undefined, string, string | undefined]>([
    [undefined, "Start", undefined],
    ["stopped", "Start", undefined],
    ["starting", "Cancel start", "Starting"],
    ["running", "Stop", "Running"],
    ["error", "Retry", "Error"],
    ["waiting", "Don't start", "Waiting"],
    ["notReachable", "Stop when back", "Not reachable"],
  ])("status %s: the run control is %s and the mark says %s", (status, control, mark) => {
    render(status);
    expect(runLabels()).toEqual([control]);
    const said = marks();
    expect(said.length).toBeLessThanOrEqual(1);
    if (mark) expect(said[0]).toMatch(new RegExp(`^${mark}`));
    else expect(said).toEqual([]);
  });

  it("shows its run control and menu on hover; Activity and Edit are menu entries", () => {
    render("running");
    expect(q(".connection-tree__connect")!.classList.contains("ui-row-actions")).toBe(true);
    expect(q('[data-testid="server-more-srv-1"]')).not.toBeNull();
    expect(q('[data-testid="server-activity-srv-1"]')).toBeNull();
  });
});
