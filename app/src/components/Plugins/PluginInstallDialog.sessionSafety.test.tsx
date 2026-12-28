/**
 * Tests for what the install dialog says and does when it replaces an
 * installed plugin (#6924): the open sessions an update ends, a disabled plugin
 * that stays disabled (and is not enabled afterwards), and an enable failure
 * after a successful install closing the dialog instead of offering Install
 * again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin, PluginManifest, PluginState, PluginTrustInfo } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { PluginInstallDialog } from "./PluginInstallDialog";

const sessions = vi.hoisted(() => ({ open: 0 }));
vi.mock("./pluginSessionImpact", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pluginSessionImpact")>()),
  usePluginOpenSessions: (plugin: InstalledPlugin | undefined) => (plugin ? sessions.open : 0),
}));

function manifest(version = "1.3.0"): PluginManifest {
  return {
    id: "k8s",
    name: "Kubernetes Exec",
    version,
    author: "k8s-contrib",
    description: "desc",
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
  };
}

const verified: PluginTrustInfo = {
  level: "verified",
  warning: "",
  keyId: "abc",
  publisher: "k8s-contrib",
  publicKey: null,
  requiresAcceptance: false,
  isBlocked: false,
};

function installed(state: PluginState): InstalledPlugin {
  return { manifest: manifest("1.2.0"), state, installedAt: 1 };
}

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();

function render(installedVersion: string | undefined = "1.2.0") {
  act(() =>
    root.render(
      withTooltip(
        React.createElement(PluginInstallDialog, {
          filePath: "/tmp/k8s-exec-1.3.0.termihub-plugin",
          manifest: manifest(),
          trust: verified,
          installedVersion,
          onClose,
        })
      )
    )
  );
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

async function clickConfirm() {
  await act(async () => {
    byTestId("plugin-install-confirm")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("PluginInstallDialog — replacing an installed plugin (#6924)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    onClose.mockReset();
    sessions.open = 0;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("says an update ends the plugin's open sessions", () => {
    sessions.open = 2;
    useAppStore.setState({ plugins: [installed("active")] });
    render();
    const note = byTestId("plugin-install-ends-sessions");
    expect(note).not.toBeNull();
    expect(note!.textContent).toContain("Updating ends its 2 open sessions");
  });

  it("has no sessions line when nothing is open", () => {
    useAppStore.setState({ plugins: [installed("active")] });
    render();
    expect(byTestId("plugin-install-ends-sessions")).toBeNull();
  });

  it("has no sessions line for a fresh install", () => {
    sessions.open = 2;
    render(undefined);
    expect(byTestId("plugin-install-ends-sessions")).toBeNull();
    expect(byTestId("plugin-install-stays-disabled")).toBeNull();
  });

  it("says a disabled plugin stays disabled and does not enable it", async () => {
    const installPlugin = vi.fn(() => Promise.resolve(null));
    const enablePlugin = vi.fn(() => Promise.resolve());
    const selectPlugin = vi.fn();
    useAppStore.setState({
      plugins: [installed("disabled")],
      installPlugin,
      enablePlugin,
      selectPlugin,
    });
    render();
    // The app's words for a plugin's state: on and off (#8176, #9850).
    const callout = byTestId("plugin-install-stays-disabled")!.textContent;
    expect(callout).toContain("It stays off");
    expect(callout).toContain(
      "Kubernetes Exec is switched off and updating doesn't switch it on. Switch it on from its page when you want it to run."
    );
    expect(callout).not.toMatch(/enable|disable/i);

    await clickConfirm();

    expect(installPlugin).toHaveBeenCalled();
    expect(enablePlugin).not.toHaveBeenCalled();
    expect(selectPlugin).toHaveBeenCalledWith("k8s");
    expect(onClose).toHaveBeenCalled();
  });

  it("enables an enabled plugin after updating it", async () => {
    const enablePlugin = vi.fn(() => Promise.resolve());
    useAppStore.setState({
      plugins: [installed("active")],
      installPlugin: vi.fn(() => Promise.resolve(null)),
      enablePlugin,
      selectPlugin: vi.fn(),
    });
    render();
    expect(byTestId("plugin-install-stays-disabled")).toBeNull();
    await clickConfirm();
    expect(enablePlugin).toHaveBeenCalledWith("k8s");
  });

  it("closes and selects the plugin when enabling fails after the install", async () => {
    const installPlugin = vi.fn(() => Promise.resolve(null));
    const selectPlugin = vi.fn();
    useAppStore.setState({
      installPlugin,
      enablePlugin: vi.fn(() => Promise.reject(new Error("load failed"))),
      selectPlugin,
    });
    render(undefined);

    await clickConfirm();

    expect(installPlugin).toHaveBeenCalledTimes(1);
    expect(selectPlugin).toHaveBeenCalledWith("k8s");
    expect(onClose).toHaveBeenCalled();
  });
});
