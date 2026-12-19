/**
 * Tests for the session-ending confirmations on the plugin detail panel
 * (#6924): Disable asks first when it would end open sessions, and Uninstall
 * names the saved connections that stop working.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { PluginDetailPanel } from "./PluginDetailPanel";

const impact = vi.hoisted(() => ({ sessions: 0, saved: 0 }));
vi.mock("./pluginSessionImpact", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pluginSessionImpact")>()),
  // The shared plugin actions (#7967) count when they ask.
  countPluginSessions: () => impact.sessions,
  countPluginSavedConnections: () => impact.saved,
}));

vi.mock("@/hooks/usePluginHostPlatform", () => ({
  usePluginHostPlatform: () => "aarch64-apple-darwin",
}));
vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: () => ({ frontendPluginsEnabled: false }),
}));

const k8s: InstalledPlugin = {
  manifest: {
    id: "k8s",
    name: "Kubernetes Exec",
    version: "1.2.0",
    author: "k8s-contrib",
    description: "Terminal backend for Kubernetes pod exec sessions.",
    license: "MIT",
    apiVersion: "1.0",
    platforms: ["macos"],
    permissions: ["terminal"],
    extensions: {
      terminalBackend: {
        connectionType: "k8s-exec",
        displayName: "Kubernetes Exec",
        configSchema: {},
      },
    },
  },
  state: "active",
  installedAt: 1,
};

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() =>
    root.render(
      withTooltip(
        React.createElement(PluginDetailPanel, { meta: { pluginId: "k8s" }, isVisible: true })
      )
    )
  );
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

async function click(id: string) {
  await act(async () => {
    byTestId(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("PluginDetailPanel — session safety (#6924)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    impact.sessions = 0;
    impact.saved = 0;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("asks before a Disable that ends open sessions", async () => {
    impact.sessions = 2;
    const disablePlugin = vi.fn(() => Promise.resolve());
    useAppStore.setState({ plugins: [k8s], disablePlugin });
    render();

    await click("plugin-action-disable");
    expect(disablePlugin).not.toHaveBeenCalled();
    const dialog = document.body;
    expect(dialog?.textContent).toContain("Switch off Kubernetes Exec?");
    expect(dialog?.textContent).toContain("This ends its 2 open sessions.");

    await click("plugin-disable-confirm");
    expect(disablePlugin).toHaveBeenCalledWith("k8s");
  });

  it("keeps the plugin on when the Disable confirmation is cancelled", async () => {
    impact.sessions = 1;
    const disablePlugin = vi.fn(() => Promise.resolve());
    useAppStore.setState({ plugins: [k8s], disablePlugin });
    render();

    await click("plugin-action-disable");
    await click("plugin-disable-cancel");
    expect(disablePlugin).not.toHaveBeenCalled();
    expect(byTestId("plugin-disable-confirm")).toBeNull();
  });

  it("disables at once when nothing is open", async () => {
    const disablePlugin = vi.fn(() => Promise.resolve());
    useAppStore.setState({ plugins: [k8s], disablePlugin });
    render();

    await click("plugin-action-disable");
    expect(disablePlugin).toHaveBeenCalledWith("k8s");
    expect(byTestId("plugin-disable-confirm")).toBeNull();
  });

  it("names the saved connections an uninstall breaks", async () => {
    impact.sessions = 1;
    impact.saved = 3;
    useAppStore.setState({ plugins: [k8s] });
    render();

    await click("plugin-action-uninstall");
    const dialog = document.body;
    expect(dialog?.textContent).toContain("This ends its 1 open session.");
    expect(dialog?.textContent).toContain(
      "3 saved connections use it and will stop working until it is reinstalled."
    );
  });
});
