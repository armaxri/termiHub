/**
 * A failed install or update says so inside the dialog (#9844): an error line
 * in the footer's status row names the plugin and the reason, the dialog stays
 * open to try again or cancel, and the store records the failure quietly
 * instead of toasting it behind the dialog.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore, type AppState } from "@/store/appStore";
import type { PluginManifest, PluginSignerChange, PluginTrustInfo } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { PluginInstallDialog } from "./PluginInstallDialog";

const MANIFEST: PluginManifest = {
  id: "docker",
  name: "Docker Exec",
  version: "1.2.0",
  author: "someone",
  description: "desc",
  license: "MIT",
  apiVersion: "1.0",
  platforms: ["macos"],
  permissions: [],
  extensions: { theme: { themes: [{ id: "t", name: "T", file: "t.json" }] } },
};

const TRUST: PluginTrustInfo = {
  level: "verified",
  warning: "",
  keyId: "sha256:aaaa",
  publisher: "someone",
  publicKey: null,
  requiresAcceptance: false,
  isBlocked: false,
};

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();

function render(installedVersion?: string) {
  act(() =>
    root.render(
      withTooltip(
        React.createElement(PluginInstallDialog, {
          filePath: "/tmp/docker.termihub-plugin",
          manifest: MANIFEST,
          trust: TRUST,
          installedVersion,
          onClose,
        })
      )
    )
  );
}

function el(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string) {
  await act(async () => {
    el(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

describe("PluginInstallDialog failure in place (#9844)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    onClose.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows a failed install in the dialog, names the plugin, and stays open", async () => {
    const installPlugin = vi
      .fn<AppState["installPlugin"]>()
      .mockRejectedValueOnce(new Error("No space left on device"));
    const enablePlugin = vi.fn(() => Promise.resolve());
    useAppStore.setState({ installPlugin, enablePlugin });
    render();

    await click("plugin-install-confirm");

    const error = el("plugin-install-error");
    expect(error).not.toBeNull();
    expect(error!.getAttribute("role")).toBe("alert");
    expect(error!.getAttribute("data-kind")).toBe("error");
    expect(error!.textContent).toBe("Couldn't install “Docker Exec”: No space left on device");
    // It sits in the footer's status row, above the actions.
    expect(error!.closest(".ui-modal__foot-status")).not.toBeNull();
    // The dialog stays open, with its confirm button there to try again.
    expect(el("plugin-install-dialog")).not.toBeNull();
    expect(el("plugin-install-confirm")).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(enablePlugin).not.toHaveBeenCalled();
    // The store records it without a toast behind the dialog.
    expect(installPlugin).toHaveBeenCalledWith(
      "/tmp/docker.termihub-plugin",
      false,
      false,
      {},
      {
        name: "Docker Exec",
        verb: "install",
        quiet: true,
      }
    );
  });

  it("names an update as an update", async () => {
    const installPlugin = vi.fn<AppState["installPlugin"]>().mockRejectedValueOnce("refused");
    useAppStore.setState({ installPlugin });
    render("1.0.0");

    await click("plugin-install-confirm");

    expect(el("plugin-install-error")!.textContent).toBe("Couldn't update “Docker Exec”: refused");
    expect(installPlugin.mock.calls[0][4]).toMatchObject({ verb: "update", quiet: true });
  });

  it("clears the error on the next attempt, which installs and closes", async () => {
    const installPlugin = vi
      .fn<AppState["installPlugin"]>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValueOnce(null);
    useAppStore.setState({
      installPlugin,
      enablePlugin: vi.fn(() => Promise.resolve()),
      selectPlugin: vi.fn(),
    });
    render();

    await click("plugin-install-confirm");
    expect(el("plugin-install-error")).not.toBeNull();

    await click("plugin-install-confirm");
    expect(installPlugin).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalled();
  });

  it("shows a failed re-issue inside the publisher-key prompt", async () => {
    const signer: PluginSignerChange = {
      pluginId: "docker",
      pluginName: "Docker Exec",
      installedKeyId: "sha256:aaaa",
      incomingKeyId: "sha256:bbbb",
      kind: "keyChanged",
    };
    const installPlugin = vi
      .fn<AppState["installPlugin"]>()
      .mockResolvedValueOnce({ version: null, signer })
      .mockRejectedValueOnce(new Error("disk error"));
    useAppStore.setState({ installPlugin });
    render("1.0.0");

    await click("plugin-install-confirm");
    await click("plugin-signer-change-ack");
    await click("plugin-signer-change-confirm");

    expect(el("plugin-signer-change-dialog")).not.toBeNull();
    const error = el("plugin-install-error");
    expect(error!.textContent).toBe("Couldn't update “Docker Exec”: disk error");
    expect(error!.closest(".ui-modal__foot-status")).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});
