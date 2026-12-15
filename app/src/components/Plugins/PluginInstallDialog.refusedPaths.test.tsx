/**
 * Tests for the install dialog's refused filesystem roots (#7699): a plugin
 * that declares a folder termiHub refuses at load (an SSH, autostart or
 * install folder, …) is shown as not installable, with the folder and the
 * reason, before the user approves anything. A safe root installs as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { PluginManifest, PluginTrustInfo, RefusedFilesystemPath } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { PluginInstallDialog } from "./PluginInstallDialog";

const SSH = "/Users/someone/.ssh";
const CAPTURES = "/Users/someone/captures";

function manifest(filesystemPaths: string[]): PluginManifest {
  return {
    id: "acme",
    name: "Acme Tool",
    version: "1.0.0",
    author: "acme",
    description: "desc",
    license: "MIT",
    apiVersion: "1.0",
    platforms: ["macos"],
    permissions: ["filesystem"],
    filesystemPaths,
    extensions: {
      theme: { themes: [{ id: "dark", name: "Dark", file: "themes/dark.json" }] },
    },
  };
}

const TRUST: PluginTrustInfo = {
  level: "untrusted",
  warning: "unverified",
  keyId: null,
  publisher: null,
  publicKey: null,
  requiresAcceptance: true,
  isBlocked: false,
};

const SSH_REFUSAL: RefusedFilesystemPath = {
  declared: SSH,
  reason: "overlaps a location whose files run as code outside the sandbox",
};

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();

function render(paths: string[], refusedFilesystemPaths?: RefusedFilesystemPath[]) {
  act(() =>
    root.render(
      withTooltip(
        React.createElement(PluginInstallDialog, {
          filePath: "/tmp/acme.termihub-plugin",
          manifest: manifest(paths),
          trust: TRUST,
          refusedFilesystemPaths,
          onClose,
        })
      )
    )
  );
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

describe("PluginInstallDialog refused filesystem roots (#7699)", () => {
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

  it("blocks the install and names the refused folder with its reason", () => {
    render([CAPTURES, SSH], [SSH_REFUSAL]);

    const banner = byTestId("plugin-install-refused-paths");
    expect(banner).not.toBeNull();
    const text = banner!.textContent ?? "";
    expect(text).toContain("cannot be installed");
    expect(text).toContain(SSH);
    expect(text).toContain("outside the sandbox");
    expect(text).not.toContain(CAPTURES);

    // No approval is offered: only Close.
    expect(byTestId("plugin-install-confirm")).toBeNull();
    expect(byTestId("plugin-install-close")).not.toBeNull();
  });

  it("closes without installing", () => {
    const installPlugin = vi.fn();
    useAppStore.setState({ installPlugin } as never);
    render([SSH], [SSH_REFUSAL]);

    act(() => {
      byTestId("plugin-install-close")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(onClose).toHaveBeenCalled();
    expect(installPlugin).not.toHaveBeenCalled();
  });

  it("offers the install as before for a safe root", () => {
    render([CAPTURES], []);

    expect(byTestId("plugin-install-refused-paths")).toBeNull();
    expect(byTestId("plugin-install-confirm")).not.toBeNull();
    expect(byTestId("plugin-install-perm-filesystem")).not.toBeNull();
  });
});
