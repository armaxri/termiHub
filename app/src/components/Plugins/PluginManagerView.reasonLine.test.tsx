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
import { checkA11y } from "@/test/axe";
import { chooseMenuItem, expectOneRowMenu, rightClick } from "@/test/rowMenuContract";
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

  it("says why a plugin failed in plain words and offers Retry (#9976)", async () => {
    const enablePlugin = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ enablePlugin });
    render([plugin("aws", "AWS CloudShell", "error", { errorMessage: "Entry point missing" })]);

    const line = byTestId("plugin-reason-aws")!;
    expect(line.getAttribute("data-state")).toBe("error");
    // The plugin page's lead; the raw text stays on the page, under Details.
    expect(line.textContent).toContain("AWS CloudShell failed to start.");
    expect(line.textContent).not.toContain("Entry point missing");
    const retry = byTestId("plugin-reason-step-retry-aws")!;
    expect(retry.textContent).toBe("Retry");
    await act(async () => retry.click());
    expect(enablePlugin).toHaveBeenCalledWith("aws");
  });

  it("leads an invalid manifest's line with plain words, not the manifest text (#9976)", () => {
    render([
      plugin("old", "Old Serial Tools", "error", {
        errorMessage: 'manifest.json: unknown permission "serial-raw"',
        invalidManifest: true,
      }),
    ]);
    const line = byTestId("plugin-reason-old")!;
    expect(line.textContent).toContain(
      "Old Serial Tools can't be switched on because its package is invalid."
    );
    expect(line.textContent).not.toContain("manifest.json");
    expect(byTestId("plugin-reason-step-details-old")).not.toBeNull();
  });

  it("says a crashed plugin was switched off after crashes and offers Switch on (#9850)", async () => {
    const enablePlugin = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({ enablePlugin });
    render([
      plugin("sysl", "Syslog Highlighter", "disabled", {
        errorMessage: "Disabled after 3 crashes",
      }),
    ]);
    const line = byTestId("plugin-reason-sysl")!;
    expect(line.textContent).toContain("Switched off after 3 crashes");
    // One word for one action: the row's step says what its menu, hover
    // action and the crash strip say.
    expect(byTestId("plugin-reason-step-retry-sysl")).toBeNull();
    const step = byTestId("plugin-reason-step-switchOn-sysl")!;
    expect(step.textContent).toBe("Switch on");
    await act(async () => step.click());
    expect(enablePlugin).toHaveBeenCalledWith("sysl");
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

  it("says the reason once, first in the row's description; the tooltip says the state word", () => {
    render([plugin("probe", "Sandbox Probe", "active", {}, JAVASCRIPT)]);
    const lines = byTestId("plugin-row-probe")!.getAttribute("aria-description")!.split("\n");
    // The line under a tree row is hidden from a screen reader: its row says it (#9338).
    expect(lines[0]).toContain("Frontend (JavaScript) plugins are switched off.");
    expect(lines[1]).toBe("Blocked");
    expect(lines.slice(1).join("\n")).not.toContain("switched off");
    expect(lines.slice(-2)).toEqual(["Version 1.0.0 · By author", "ID probe"]);
  });

  it("keeps the line out of the tree for assistive tech, its steps pointer-only (#9338)", () => {
    render([plugin("aws", "AWS CloudShell", "error", { errorMessage: "Entry point missing" })]);
    expect(byTestId("plugin-reason-aws")!.getAttribute("aria-hidden")).toBe("true");
    expect(byTestId("plugin-reason-step-retry-aws")!.tabIndex).toBe(-1);
  });

  it("offers a gate's step to Settings first in the row menu, the keyboard's way (#9338)", () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    render([plugin("probe", "Sandbox Probe", "active", {}, JAVASCRIPT)]);
    const menu = expectOneRowMenu(byTestId("plugin-row-probe")!);
    expect(menu.slice(0, 2)).toEqual(["Open frontend plugin settings", "---"]);
    rightClick(byTestId("plugin-row-probe")!);
    chooseMenuItem("plugin-menu-step-openSettings-probe");
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "plugins",
      section: FRONTEND_PLUGIN_GATE_ANCHOR,
    });
  });

  it("a plugin tree with reason lines passes axe (#9338)", async () => {
    render([
      plugin("probe", "Sandbox Probe", "active", {}, JAVASCRIPT),
      plugin("aws", "AWS CloudShell", "error", { errorMessage: "Entry point missing" }),
      plugin("k8s", "Kubernetes Exec", "active"),
    ]);
    const tree = byTestId("plugin-rows")!;
    expect(tree.getAttribute("role")).toBe("tree");
    expect(byTestId("plugin-reason-aws")).not.toBeNull();
    expect(await checkA11y(tree)).toHaveNoViolations();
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
