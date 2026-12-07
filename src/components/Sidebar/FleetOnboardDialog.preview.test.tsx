/**
 * The fleet-onboard preview counts what Add will create (#6698): with "Skip
 * hosts already present" on, a host already in the folder is named as skipped
 * and left out of the count and the Add label.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { FleetOnboardDialog } from "./FleetOnboardDialog";
import { TooltipProvider } from "@/components/ui";
import type { InventoryHost, SavedConnection } from "@/types/connection";

vi.mock("@/services/api", () => ({}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const text = (testId: string) => q(testId)?.textContent?.trim() ?? "";

function ssh(id: string, host: string): SavedConnection {
  return { id, name: id, folderId: null, config: { type: "ssh", config: { host } } };
}

function pickTemplate(label: string) {
  const trigger = q("fleet-onboard-template") as HTMLButtonElement;
  act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const option = Array.from(document.querySelectorAll('[role="option"]')).find((o) =>
    o.textContent?.includes(label)
  ) as HTMLElement;
  act(() => {
    option.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

setupConnectionsRegion();

const ROWS: InventoryHost[] = [
  { host: "db1.internal", label: "db1" },
  { host: "db2.internal", label: "db2" },
  { host: "web.internal", label: "web" },
];

describe("FleetOnboardDialog preview (#6698)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ bulkAddConnections: vi.fn() });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render() {
    seedConnectionsRegion({ connections: [ssh("template", "web.internal")], folders: [] });
    await act(async () =>
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(FleetOnboardDialog, {
            open: true,
            onOpenChange: () => {},
            rows: ROWS,
            sourceLabel: "a CSV inventory",
          }),
        })
      )
    );
    await flushAsync();
  }

  it("counts every row until a template is picked", async () => {
    await render();
    expect(text("fleet-onboard-count")).toBe("3 hosts to onboard");
    expect(text("fleet-onboard-import")).toBe("Add");
  });

  it("names the skipped host and counts only the hosts it adds", async () => {
    await render();
    pickTemplate("template");
    expect(text("fleet-onboard-import")).toBe("Add 2");
    expect(text("fleet-onboard-count")).toBe(
      "2 of 3 hosts to onboard · 1 already in this folder, skipped"
    );
    expect(q("fleet-onboard-skipped-web.internal")).not.toBeNull();
    expect(q("fleet-onboard-skipped-db1.internal")).toBeNull();
  });

  it("counts every row again once skipping is turned off", async () => {
    await render();
    pickTemplate("template");
    act(() => q("fleet-onboard-dedupe").click());
    expect(text("fleet-onboard-import")).toBe("Add 3");
    expect(text("fleet-onboard-count")).toBe("3 hosts to onboard");
    expect(q("fleet-onboard-skipped-web.internal")).toBeNull();
  });
});
