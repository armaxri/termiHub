/**
 * A blocked, failed or crashed plugin row explains itself at rest (#9055): the
 * shared reason line of agents, services and monitors, under the row, with the
 * reason and the step that fixes it. A plugin that is on, or one the user
 * switched off, stays one line.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin, PluginExtensions, PluginState } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { FRONTEND_PLUGIN_GATE_ANCHOR } from "@/components/Settings/settingsAnchors";
import { PluginManagerView } from "./PluginManagerView";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@/services/api", () => ({
  previewPlugin: vi.fn(),
  assessPluginTrust: vi.fn(),
  checkPluginUpdates: vi.fn(),
  fetchPluginIndex: vi.fn().mockResolvedValue({ url: "", isDefault: true, entries: [] }),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: () => ({ frontendPluginsEnabled: false }),
}));

const TERMINAL: PluginExtensions = {
  terminalBackend: { connectionType: "x", displayName: "X", configSchema: {} },
};
const JAVASCRIPT: PluginExtensions = {
  protocolParser: { name: "p", description: "P", entryPoint: "index.js" },
};

function plugin(
  id: string,
  name: string,
  state: PluginState,
  extra: Partial<InstalledPlugin> = {},
  extensions: PluginExtensions = TERMINAL
): InstalledPlugin {
  return {
    manifest: {
      id,
      name,
      version: "1.0.0",
      author: "author",
      description: "desc",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["macos"],
      permissions: ["terminal"],
      extensions,
    },
    state,
    installedAt: 1767225600000,
    ...extra,
  };
}

let container: HTMLDivElement;
let root: Root;

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function render(plugins: InstalledPlugin[]) {
  useAppStore.setState({ plugins });
  act(() => root.render(withTooltip(React.createElement(PluginManagerView))));
}

describe("plugin row reason line (#9055)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("says why a blocked plugin waits and opens the switch that frees it", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    render([plugin("probe", "Sandbox Probe", "active", {}, JAVASCRIPT)]);

    const line = byTestId("plugin-reason-probe")!;
    expect(line).not.toBeNull();
    // The shared line, in the Blocked mark's amber.
    expect(line.classList.contains("service-row__reason")).toBe(true);
    expect(line.getAttribute("data-state")).toBe("warning");
    expect(line.textContent).toContain(
      "Frontend (JavaScript) plugins are switched off. Turn them on in Settings ▸ Plugins."
    );
    const step = byTestId("plugin-reason-step-openSettings-probe")!;
    expect(step.textContent).toBe("Open frontend plugin settings");
    act(() => step.click());
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "plugins",
      section: FRONTEND_PLUGIN_GATE_ANCHOR,
    });
  });

  it("says why a plugin failed and offers Retry", async () => {
    const enablePlugin = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ enablePlugin });
    render([plugin("aws", "AWS CloudShell", "error", { errorMessage: "Entry point missing" })]);

    const line = byTestId("plugin-reason-aws")!;
    expect(line.getAttribute("data-state")).toBe("error");
    expect(line.textContent).toContain("Entry point missing");
    const retry = byTestId("plugin-reason-step-retry-aws")!;
    expect(retry.textContent).toBe("Retry");
    await act(async () => retry.click());
    expect(enablePlugin).toHaveBeenCalledWith("aws");
  });

  it("says a crashed plugin was switched off after crashes and offers Retry", () => {
    render([
      plugin("sysl", "Syslog Highlighter", "disabled", {
        errorMessage: "Disabled after 3 crashes",
      }),
    ]);
    const line = byTestId("plugin-reason-sysl")!;
    expect(line.textContent).toContain("Switched off after 3 crashes");
    expect(byTestId("plugin-reason-step-retry-sysl")).not.toBeNull();
  });

  it("offers Show details for an incompatible plugin, whose retry cannot help", () => {
    const selectPlugin = vi.fn();
    useAppStore.setState({ selectPlugin });
    render([plugin("old", "Old Plugin", "incompatible")]);
    const line = byTestId("plugin-reason-old")!;
    expect(line.textContent).toContain("Old Plugin does not work with this version of termiHub.");
    expect(byTestId("plugin-reason-step-retry-old")).toBeNull();
    const details = byTestId("plugin-reason-step-details-old")!;
    act(() => details.click());
    expect(selectPlugin).toHaveBeenCalledWith("old");
  });

  it("keeps the reason out of the tooltip, which says the state word only", () => {
    render([plugin("probe", "Sandbox Probe", "active", {}, JAVASCRIPT)]);
    const lines = byTestId("plugin-row-probe")!.getAttribute("aria-description")!.split("\n");
    expect(lines[0]).toBe("Blocked");
    expect(lines.join("\n")).not.toContain("switched off");
    expect(lines.slice(-2)).toEqual(["Version 1.0.0 · By author", "ID probe"]);
  });

  it("shows no line for a plugin that is on or one the user switched off", () => {
    render([
      plugin("k8s", "Kubernetes Exec", "active"),
      plugin("logcol", "Log Colorizer", "disabled"),
    ]);
    expect(byTestId("plugin-row-k8s")).not.toBeNull();
    expect(byTestId("plugin-row-logcol")).not.toBeNull();
    expect(container.querySelector('[data-testid^="plugin-reason-"]')).toBeNull();
  });
});
