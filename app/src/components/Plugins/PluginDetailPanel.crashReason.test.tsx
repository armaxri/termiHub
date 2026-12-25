/**
 * A Crashed plugin's page explains the crash as well as the session's crash
 * strip does (#8557): its banner adds the last exit reason from the
 * `plugin-sandbox` process status, worded by the strip's own helper.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin } from "@/types/plugin";
import type { PluginProcessStatus, PluginSandboxView } from "@/store/pluginSandboxBridge";
import { withTooltip } from "@/test/tooltip";
import { PluginDetailPanel } from "./PluginDetailPanel";
import { pluginExitReason } from "@/components/Terminal/pluginExitCopy";

vi.mock("@/hooks/usePluginHostPlatform", () => ({
  usePluginHostPlatform: () => "aarch64-apple-darwin",
}));

vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: () => ({ frontendPluginsEnabled: false }),
}));

let mockSandbox: PluginSandboxView = { plugins: {} };
vi.mock("@/store/usePluginSandbox", () => ({
  usePluginSandbox: () => mockSandbox,
}));

const CRASHED = "Switched off after 3 crashes";
const EXIT = "plugin process exited with signal 11";

function plugin(errorMessage?: string): InstalledPlugin {
  return {
    manifest: {
      id: "acme",
      name: "Acme Modbus",
      version: "1.0.0",
      author: "acme",
      description: "",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["macos"],
      permissions: ["terminal"],
      extensions: {
        terminalBackend: { connectionType: "acme", displayName: "Acme", configSchema: {} },
      },
    },
    state: "disabled",
    errorMessage,
    installedAt: 1767225600000,
  };
}

function withProcess(process: PluginProcessStatus): PluginSandboxView {
  return {
    plugins: { acme: { isolation: "full", enforced: [], missing: [], denials: [], process } },
  };
}

const DISABLED: PluginProcessStatus = {
  state: "disabled",
  sessions: 0,
  crashes: 4,
  maxRestarts: 3,
  autoDisabled: CRASHED,
  lastExit: { kind: "crashed", message: EXIT },
};

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() =>
    root.render(withTooltip(<PluginDetailPanel meta={{ pluginId: "acme" }} isVisible={true} />))
  );
}

const banner = () => container.querySelector('[data-testid="plugin-detail-disabled-reason"]');
const exitLine = () =>
  container.querySelector('[data-testid="plugin-detail-disabled-reason-exit"]');

describe("PluginDetailPanel crash reason (#8557)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    mockSandbox = { plugins: {} };
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the last exit reason under 'Switched off after 3 crashes'", () => {
    mockSandbox = withProcess(DISABLED);
    useAppStore.setState({ plugins: [plugin()] });
    render();
    expect(banner()?.textContent).toContain(CRASHED);
    expect(exitLine()?.textContent).toBe("Last exit: Plugin process exited with signal 11");
    // Worded exactly as the crash strip words it.
    expect(exitLine()?.textContent).toBe(`Last exit: ${pluginExitReason(EXIT)}`);
    expect(container.querySelector('[data-testid="plugin-action-enable"]')).not.toBeNull();
  });

  it("omits the line when the sandbox knows no failure", () => {
    mockSandbox = withProcess({ ...DISABLED, lastExit: { kind: "stopped", message: "stopped" } });
    useAppStore.setState({ plugins: [plugin()] });
    render();
    expect(banner()?.textContent).toBe(CRASHED);
    expect(exitLine()).toBeNull();
  });

  it("omits the line for a plugin without sandbox status", () => {
    useAppStore.setState({ plugins: [plugin(CRASHED)] });
    render();
    expect(banner()?.textContent).toBe(CRASHED);
    expect(exitLine()).toBeNull();
  });

  it("shows no exit line for a plugin the user switched off", () => {
    mockSandbox = withProcess({ ...DISABLED, autoDisabled: undefined, state: "idle" });
    useAppStore.setState({ plugins: [plugin()] });
    render();
    expect(banner()).toBeNull();
    expect(exitLine()).toBeNull();
  });
});
