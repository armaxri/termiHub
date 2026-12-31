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
import { tooltipOf } from "@/test/tooltip";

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

  async function render(sourcePath?: string) {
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
            sourcePath,
          }),
        })
      )
    );
    await flushAsync();
  }

  it("counts every row until a template is picked", async () => {
    await render();
    expect(text("fleet-onboard-count")).toBe("3 of 3 hosts selected");
    expect(text("fleet-onboard-import")).toBe("Add");
  });

  it("names the skipped host and counts only the hosts it adds", async () => {
    await render();
    pickTemplate("template");
    expect(text("fleet-onboard-import")).toBe("Add 2");
    expect(text("fleet-onboard-count")).toBe(
      "2 of 2 hosts selected · 1 already in this folder, skipped"
    );
    expect(q("fleet-onboard-skipped-web.internal")).not.toBeNull();
    expect(q("fleet-onboard-skipped-db1.internal")).toBeNull();
  });

  it("counts every row again once skipping is turned off", async () => {
    await render();
    pickTemplate("template");
    act(() => q("fleet-onboard-dedupe").click());
    expect(text("fleet-onboard-import")).toBe("Add 3");
    expect(text("fleet-onboard-count")).toBe("3 of 3 hosts selected");
    expect(q("fleet-onboard-skipped-web.internal")).toBeNull();
  });

  it("ticks every host, and adds only the ticked ones (import-1, #7524)", async () => {
    const onboard = vi.fn();
    useAppStore.setState({ bulkAddConnections: onboard });
    await render();
    pickTemplate("template");
    // The skipped host is muted and cannot be ticked into the import.
    expect(q("fleet-onboard-host-web.internal").dataset.skipped).toBe("true");
    expect(q("fleet-onboard-check-web.internal").hasAttribute("disabled")).toBe(true);
    expect(q("fleet-onboard-check-db1.internal").getAttribute("aria-checked")).toBe("true");
    expect(q("fleet-onboard-select-all").getAttribute("aria-checked")).toBe("true");

    act(() => q("fleet-onboard-check-db2.internal").click());
    expect(q("fleet-onboard-check-db2.internal").getAttribute("aria-checked")).toBe("false");
    expect(q("fleet-onboard-select-all").getAttribute("aria-checked")).toBe("mixed");
    expect(text("fleet-onboard-import")).toBe("Add 1");

    act(() => q("fleet-onboard-import").click());
    expect(onboard).toHaveBeenCalledOnce();
    const added = onboard.mock.calls[0][0] as SavedConnection[];
    expect(added.map((c) => (c.config.config as { host: string }).host)).toEqual(["db1.internal"]);
  });

  it("unticks and reticks every host with the select-all box", async () => {
    await render();
    pickTemplate("template");
    act(() => q("fleet-onboard-select-all").click());
    expect(q("fleet-onboard-check-db1.internal").getAttribute("aria-checked")).toBe("false");
    expect((q("fleet-onboard-import") as HTMLButtonElement).disabled).toBe(true);
    act(() => q("fleet-onboard-select-all").click());
    expect(text("fleet-onboard-import")).toBe("Add 2");
  });

  it("names the source file, its full path in the tooltip", async () => {
    await render("/home/me/inventory/hosts.csv");
    expect(text("fleet-onboard-source")).toBe("Reading hosts from hosts.csv");
    // In the shared tooltip, never a native title (#9896).
    expect(q("fleet-onboard-source").querySelector("[title]")).toBeNull();
    expect(tooltipOf(q("fleet-onboard-source-file"))).toBe("/home/me/inventory/hosts.csv");
  });
});
