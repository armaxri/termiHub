/**
 * One order for every state of the plugin page (#9948): the header, then why
 * the plugin is not running (an error, a crash, a host switch-off or a switch
 * it waits for), then the actions, then the description and the reference
 * sections. A crashed plugin's reason and its Switch on no longer sit below
 * Extension points, Supported platforms and Permissions, where a small window
 * pushed them out of view. Target triples move into each platform row's
 * tooltip, and the plugin type reads as plain text.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin, PluginManifest, PluginState } from "@/types/plugin";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { PluginDetailPanel } from "./PluginDetailPanel";

vi.mock("@/hooks/usePluginHostPlatform", () => ({
  usePluginHostPlatform: () => "aarch64-apple-darwin",
}));

vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: () => ({ frontendPluginsEnabled: false }),
}));

vi.mock("@/store/usePluginSandbox", () => ({
  usePluginSandbox: () => ({ plugins: {} }),
}));

function manifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id: "k8s",
    name: "Kubernetes Exec",
    version: "1.2.0",
    author: "k8s-contrib",
    description: "Open shells in Kubernetes pods.",
    license: "MIT",
    apiVersion: "1.0",
    platforms: ["linux", "macos", "windows"],
    permissions: ["terminal", "network", "filesystem"],
    updateUrl: "https://example.com/k8s/update.json",
    extensions: {
      terminalBackend: {
        connectionType: "k8s-exec",
        displayName: "Kubernetes Exec",
        configSchema: {},
        libraries: {
          "aarch64-apple-darwin": "backend/aarch64-apple-darwin/libk8s.dylib",
          "x86_64-unknown-linux-gnu": "backend/x86_64-unknown-linux-gnu/libk8s.so",
        },
      },
    },
    ...overrides,
  };
}

function plugin(state: PluginState, errorMessage?: string): InstalledPlugin {
  return { manifest: manifest(), state, errorMessage, installedAt: 1767225600000 };
}

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() =>
    root.render(withTooltip(<PluginDetailPanel meta={{ pluginId: "k8s" }} isVisible={true} />))
  );
}

const q = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);
const desc = () => container.querySelector(".plugin-detail__desc");
const actions = () => container.querySelector(".plugin-detail__actions");

/** Whether `a` comes before `b` in the page. */
function before(a: Element | null, b: Element | null): boolean {
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  return (a!.compareDocumentPosition(b!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** The reference sections every native plugin page lists. */
const references = () => [
  desc(),
  q("plugin-detail-extension-points"),
  q("plugin-detail-platforms"),
  q("plugin-detail-permissions"),
  q("plugin-update"),
];

describe("PluginDetailPanel layout order (#9948)", () => {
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

  it.each([
    ["crashed", "Switched off after 3 crashes"],
    ["switched off by the host", "Disabled: needs host API 1.3"],
  ])("puts a %s plugin's reason and Switch on above the reference sections", (_, reason) => {
    useAppStore.setState({ plugins: [plugin("disabled", reason)] });
    render();
    const callout = q("plugin-detail-disabled-reason");
    const switchOn = q("plugin-action-enable");
    expect(before(q("plugin-detail-status"), callout)).toBe(true);
    expect(before(callout, actions())).toBe(true);
    expect(actions()?.contains(switchOn)).toBe(true);
    for (const section of references()) expect(before(actions(), section)).toBe(true);
  });

  it("puts a switched-off plugin's Switch on above the reference sections", () => {
    useAppStore.setState({ plugins: [plugin("disabled")] });
    render();
    expect(q("plugin-detail-disabled-reason")).toBeNull();
    expect(actions()?.contains(q("plugin-action-enable"))).toBe(true);
    for (const section of references()) expect(before(actions(), section)).toBe(true);
  });

  it("puts a failed plugin's error and Retry in the same place", () => {
    useAppStore.setState({ plugins: [plugin("error", "dependency aws CLI not found")] });
    render();
    const callout = q("plugin-detail-error");
    expect(before(callout, actions())).toBe(true);
    expect(actions()?.contains(q("plugin-action-retry"))).toBe(true);
    for (const section of references()) expect(before(actions(), section)).toBe(true);
  });

  it("puts the actions of a running plugin above the reference sections", () => {
    useAppStore.setState({ plugins: [plugin("active")] });
    render();
    expect(actions()?.contains(q("plugin-action-disable"))).toBe(true);
    for (const section of references()) expect(before(actions(), section)).toBe(true);
  });

  it("names each platform plainly and keeps its target triple in the row's tooltip", () => {
    useAppStore.setState({ plugins: [plugin("active")] });
    render();
    const mac = q("plugin-detail-platform-aarch64-apple-darwin")!;
    expect(mac.textContent).toContain("macOS (Apple Silicon)");
    expect(mac.textContent).not.toContain("aarch64-apple-darwin");
    expect(mac.querySelector("code")).toBeNull();
    const label = q("plugin-detail-platform-label-aarch64-apple-darwin");
    expect(label?.getAttribute("tabindex")).toBe("0");
    expect(tooltipOf(label)).toBe("aarch64-apple-darwin");
    expect(tooltipOf(q("plugin-detail-platform-label-x86_64-unknown-linux-gnu"))).toBe(
      "x86_64-unknown-linux-gnu"
    );
  });

  it("writes the plugin type in plain text, not code font", () => {
    useAppStore.setState({ plugins: [plugin("active")] });
    render();
    const meta = container.querySelector(".plugin-detail__meta")!;
    expect(meta.textContent).toContain("terminal backend");
    expect(meta.querySelector("code")).toBeNull();
  });
});
