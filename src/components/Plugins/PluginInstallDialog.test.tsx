/**
 * Tests for the install-from-file dialog (#1997, code-signing #2036): rendering
 * the parsed manifest and requested-permissions list, the four-state provenance
 * banner, and the install/cancel actions dispatching to the store with the right
 * trust flags.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type {
  PluginManifest,
  PluginSignerChange,
  PluginTrustInfo,
  PluginVersionChange,
} from "@/types/plugin";
import type { AppState } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { PluginInstallDialog } from "./PluginInstallDialog";

function manifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id: "k8s",
    name: "Kubernetes Exec",
    version: "1.2.0",
    author: "k8s-contrib",
    description: "desc",
    license: "MIT",
    apiVersion: "1.0",
    platforms: ["macos"],
    permissions: ["terminal", "network", "filesystem"],
    extensions: {
      terminalBackend: {
        connectionType: "k8s-exec",
        displayName: "Kubernetes Exec",
        configSchema: {},
      },
    },
    ...overrides,
  };
}

function trust(overrides: Partial<PluginTrustInfo> = {}): PluginTrustInfo {
  return {
    level: "untrusted",
    warning: "This plugin comes from an unverified source. Only install plugins you trust.",
    keyId: null,
    publisher: null,
    publicKey: null,
    requiresAcceptance: true,
    isBlocked: false,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();

function render(
  m: PluginManifest,
  t: PluginTrustInfo = trust(),
  filePath = "/tmp/k8s-exec-1.2.0.termihub-plugin"
) {
  act(() =>
    root.render(
      withTooltip(
        React.createElement(PluginInstallDialog, { filePath, manifest: m, trust: t, onClose })
      )
    )
  );
}

function clickConfirm() {
  return act(async () => {
    document
      .querySelector('[data-testid="plugin-install-confirm"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("PluginInstallDialog (#1997/#2036)", () => {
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

  it("renders the parsed manifest and requested permissions", () => {
    render(manifest());
    const dialog = document.querySelector('[data-testid="plugin-install-dialog"]')!;
    const text = dialog.textContent ?? "";
    expect(text).toContain("k8s-exec-1.2.0.termihub-plugin");
    expect(text).toContain("Kubernetes Exec");
    expect(text).toContain("1.2.0");
    expect(text).toContain("k8s-contrib");
    expect(text).toContain("Terminal backend");
    expect(document.querySelector('[data-testid="plugin-install-perm-terminal"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="plugin-install-perm-filesystem"]')).not.toBeNull();
    expect(text).toContain("read and write files");
  });

  it("lists every declared filesystem path under the filesystem permission", () => {
    render(manifest({ filesystemPaths: ["/Users/someone/captures", "/var/log/app"] }));
    const items = Array.from(
      document.querySelectorAll('[data-testid="plugin-install-filesystem-paths"] li')
    ).map((li) => li.textContent);
    expect(items).toEqual(["/Users/someone/captures", "/var/log/app"]);
  });

  it("shows a placeholder folder with the folder it resolves to (#4533)", () => {
    act(() =>
      root.render(
        withTooltip(
          React.createElement(PluginInstallDialog, {
            filePath: "/tmp/k8s.termihub-plugin",
            manifest: manifest({ filesystemPaths: ["${home}/.kube", "/var/log/app"] }),
            trust: trust(),
            resolvedFilesystemPaths: [
              { declared: "${home}/.kube", resolved: "/Users/someone/.kube" },
            ],
            onClose,
          })
        )
      )
    );
    const items = Array.from(
      document.querySelectorAll('[data-testid="plugin-install-filesystem-paths"] li')
    ).map((li) => li.textContent);
    expect(items).toEqual(["${home}/.kube → /Users/someone/.kube", "/var/log/app"]);
  });

  it("shows no path list when the plugin declares no filesystem paths", () => {
    render(manifest());
    expect(document.querySelector('[data-testid="plugin-install-filesystem-paths"]')).toBeNull();
  });

  it("warns that a native terminal-backend plugin is native code in a sandbox", () => {
    render(manifest());
    const warning = document.querySelector('[data-testid="plugin-install-native-warning"]');
    expect(warning).not.toBeNull();
    const text = warning!.textContent ?? "";
    expect(text).toContain("Native code");
    expect(text).toContain("sandboxed process");
    expect(text).toContain("sources you trust");
    expect(text).not.toContain("unsandboxed");
  });

  it("says a native plugin needs the native switch and trust before it runs (#6922)", () => {
    render(manifest());
    const note = document.querySelector(
      '[data-testid="plugin-install-native-warning"] [data-testid="plugin-install-gate-note"]'
    );
    expect(note?.textContent).toBe(
      "After installing, turn on native plugins and trust this plugin in Settings ▸ Plugins before it runs."
    );
  });

  it("says a JavaScript plugin needs the frontend switch while it is off (#6922)", () => {
    render(
      manifest({
        permissions: [],
        extensions: {
          protocolParser: { name: "hex", description: "Hex", entryPoint: "parser.js" },
        },
      })
    );
    expect(document.querySelector('[data-testid="plugin-install-native-warning"]')).toBeNull();
    expect(
      document.querySelector(
        '[data-testid="plugin-install-frontend-warning"] [data-testid="plugin-install-gate-note"]'
      )?.textContent
    ).toBe(
      "After installing, turn on frontend (JavaScript) plugins in Settings ▸ Plugins before it runs."
    );
  });

  it("has no switch note for a theme-only plugin (#6922)", () => {
    render(
      manifest({
        permissions: [],
        extensions: { theme: { themes: [{ id: "t", name: "T", file: "t.json" }] } },
      })
    );
    expect(document.querySelector('[data-testid="plugin-install-gate-note"]')).toBeNull();
  });

  it("omits the native-code warning for a non-native (theme-only) plugin", () => {
    render(
      manifest({
        permissions: [],
        extensions: { theme: { themes: [{ id: "t", name: "T", file: "t.json" }] } },
      })
    );
    expect(document.querySelector('[data-testid="plugin-install-native-warning"]')).toBeNull();
  });

  it("hides the native-code warning for a tampered (blocked) package", () => {
    render(manifest(), trust({ level: "tampered", warning: "blocked", isBlocked: true }));
    expect(document.querySelector('[data-testid="plugin-install-native-warning"]')).toBeNull();
  });

  it("shows a no-permissions note when none are requested", () => {
    render(manifest({ permissions: [] }));
    expect(document.querySelector('[data-testid="plugin-install-no-perms"]')).not.toBeNull();
  });

  describe("JavaScript plugin access (#6923)", () => {
    const parser = (permissions: PluginManifest["permissions"] = []) =>
      manifest({
        permissions,
        extensions: {
          protocolParser: { name: "hex", description: "Hex", entryPoint: "parser.js" },
        },
      });
    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);

    it("warns that a protocol parser runs weakly isolated JavaScript with full access", () => {
      render(parser());
      const text = q("plugin-install-frontend-warning")?.textContent ?? "";
      expect(text).toContain("JavaScript — weakly isolated");
      expect(text).toContain(
        "full access to the app and your connections, and only weak isolation"
      );
      expect(text).toContain("whatever it lists below");
      expect(text).toContain("sources you trust");
      expect(q("plugin-install-native-warning")).toBeNull();
    });

    it("warns for a status-bar widget too", () => {
      render(
        manifest({
          permissions: [],
          extensions: {
            statusBarWidget: { entryPoint: "widget.js", position: "right" },
          },
        })
      );
      expect(q("plugin-install-frontend-warning")).not.toBeNull();
    });

    it("never calls a JavaScript plugin harmless when it lists no permissions", () => {
      render(parser());
      expect(q("plugin-install-perm-title")?.textContent).toBe("What it says it uses");
      const empty = q("plugin-install-no-perms")?.textContent ?? "";
      expect(empty).not.toContain("no special permissions");
      expect(empty).toContain("does not limit its JavaScript");
    });

    it("labels a JavaScript plugin's permissions as what it says it uses", () => {
      render(parser(["terminal"]));
      expect(q("plugin-install-perm-title")?.textContent).toBe("What it says it uses");
      expect(q("plugin-install-perm-terminal")).not.toBeNull();
    });

    it("keeps the warning on the update route", () => {
      act(() =>
        root.render(
          withTooltip(
            React.createElement(PluginInstallDialog, {
              filePath: "/tmp/hex-2.0.0.termihub-plugin",
              manifest: parser(),
              trust: trust(),
              installedVersion: "1.0.0",
              onClose,
            })
          )
        )
      );
      expect(q("plugin-install-frontend-warning")).not.toBeNull();
    });

    it("hides the warning for a tampered (blocked) package", () => {
      render(parser(), trust({ level: "tampered", warning: "blocked", isBlocked: true }));
      expect(q("plugin-install-frontend-warning")).toBeNull();
    });

    it("leaves native and theme plugins with the requested-permissions wording", () => {
      render(manifest({ permissions: [] }));
      expect(q("plugin-install-frontend-warning")).toBeNull();
      expect(q("plugin-install-perm-title")?.textContent).toBe("Requested permissions");
      expect(q("plugin-install-no-perms")?.textContent).toBe(
        "This plugin requests no special permissions."
      );
    });
  });

  it("shows the untrusted-source banner for an unsigned package", () => {
    render(manifest());
    const banner = document.querySelector('[data-testid="plugin-install-trust-untrusted"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent ?? "").toContain("Untrusted source");
  });

  it("installs (accepting risk) then enables on confirm, selects the plugin, and closes", async () => {
    const installPlugin = vi.fn(() => Promise.resolve(null));
    const enablePlugin = vi.fn(() => Promise.resolve());
    const selectPlugin = vi.fn();
    useAppStore.setState({ installPlugin, enablePlugin, selectPlugin });
    render(manifest());

    await clickConfirm();

    // Unsigned → acceptUntrusted true, trustPublisher false.
    expect(installPlugin).toHaveBeenCalledWith(
      "/tmp/k8s-exec-1.2.0.termihub-plugin",
      true,
      false,
      {}
    );
    expect(enablePlugin).toHaveBeenCalledWith("k8s");
    expect(selectPlugin).toHaveBeenCalledWith("k8s");
    expect(onClose).toHaveBeenCalled();
  });

  it("verified publisher installs with no risk gate", async () => {
    const installPlugin = vi.fn(() => Promise.resolve(null));
    useAppStore.setState({ installPlugin, enablePlugin: vi.fn(() => Promise.resolve()) });
    render(
      manifest(),
      trust({
        level: "verified",
        warning: "",
        keyId: "sha256:ab12cd34ef56ab12cd34ef569f0e9f0e",
        publisher: "ACME Terminals",
        requiresAcceptance: false,
      })
    );

    const banner = document.querySelector('[data-testid="plugin-install-trust-verified"]');
    expect(banner!.textContent ?? "").toContain("Verified publisher");
    expect(banner!.textContent ?? "").toContain("ACME Terminals");

    await clickConfirm();
    // Verified → neither accept nor trust flag.
    expect(installPlugin).toHaveBeenCalledWith(
      "/tmp/k8s-exec-1.2.0.termihub-plugin",
      false,
      false,
      {}
    );
  });

  it("signed-unknown key pins the publisher when the box is ticked", async () => {
    const installPlugin = vi.fn(() => Promise.resolve(null));
    useAppStore.setState({ installPlugin, enablePlugin: vi.fn(() => Promise.resolve()) });
    render(
      manifest(),
      trust({
        level: "signed",
        warning: "",
        keyId: "sha256:77de11aa22bb33cc44dd55ee66ff1a3c",
        publicKey: "cHVia2V5",
        requiresAcceptance: true,
      })
    );

    expect(document.querySelector('[data-testid="plugin-install-trust-signed"]')).not.toBeNull();

    // Tick "Trust this publisher".
    act(() =>
      document
        .querySelector('[data-testid="plugin-install-trust-publisher"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }))
    );
    await clickConfirm();

    // Signed + ticked → acceptUntrusted false, trustPublisher true.
    expect(installPlugin).toHaveBeenCalledWith(
      "/tmp/k8s-exec-1.2.0.termihub-plugin",
      false,
      true,
      {}
    );
  });

  it("tampered package is blocked with no install action", () => {
    const installPlugin = vi.fn(() => Promise.resolve(null));
    useAppStore.setState({ installPlugin });
    render(
      manifest(),
      trust({ level: "tampered", warning: "Installation is blocked.", isBlocked: true })
    );

    expect(document.querySelector('[data-testid="plugin-install-trust-tampered"]')).not.toBeNull();
    // No install/confirm button, only Close.
    expect(document.querySelector('[data-testid="plugin-install-confirm"]')).toBeNull();
    expect(document.querySelector('[data-testid="plugin-install-close"]')).not.toBeNull();

    act(() =>
      document
        .querySelector('[data-testid="plugin-install-close"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }))
    );
    expect(installPlugin).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("closes without installing on Cancel", () => {
    const installPlugin = vi.fn(() => Promise.resolve(null));
    useAppStore.setState({ installPlugin });
    render(manifest());

    act(() =>
      document
        .querySelector('[data-testid="plugin-install-cancel"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }))
    );
    expect(installPlugin).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  describe("version-change confirmation (PLG-012)", () => {
    const downgrade: PluginVersionChange = {
      pluginId: "k8s",
      pluginName: "Kubernetes Exec",
      installedVersion: "1.4.0",
      incomingVersion: "1.2.0",
      kind: "downgrade",
    };

    async function flush() {
      await act(async () => {
        for (let i = 0; i < 5; i++) await Promise.resolve();
      });
    }

    function click(testId: string) {
      return act(async () => {
        document
          .querySelector(`[data-testid="${testId}"]`)!
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
    }

    it("asks before replacing with an older version, then installs confirmed", async () => {
      const installPlugin = vi
        .fn<AppState["installPlugin"]>()
        .mockResolvedValueOnce({ version: downgrade, signer: null })
        .mockResolvedValueOnce(null);
      const enablePlugin = vi.fn(() => Promise.resolve());
      const selectPlugin = vi.fn();
      useAppStore.setState({ installPlugin, enablePlugin, selectPlugin });
      render(manifest());

      await clickConfirm();
      await flush();

      // Refused without confirmation: nothing enabled, confirm prompt shown.
      expect(installPlugin).toHaveBeenCalledTimes(1);
      expect(installPlugin).toHaveBeenLastCalledWith(
        "/tmp/k8s-exec-1.2.0.termihub-plugin",
        true,
        false,
        {}
      );
      expect(enablePlugin).not.toHaveBeenCalled();
      const prompt = document.querySelector('[data-testid="plugin-version-change-dialog"]');
      expect(prompt).not.toBeNull();
      expect(prompt!.textContent).toContain("Replace Kubernetes Exec 1.4.0 with older 1.2.0?");

      await click("plugin-version-change-confirm");
      await flush();

      expect(installPlugin).toHaveBeenCalledTimes(2);
      expect(installPlugin).toHaveBeenLastCalledWith(
        "/tmp/k8s-exec-1.2.0.termihub-plugin",
        true,
        false,
        { confirmVersionChange: true }
      );
      expect(enablePlugin).toHaveBeenCalledWith("k8s");
      expect(selectPlugin).toHaveBeenCalledWith("k8s");
      expect(onClose).toHaveBeenCalled();
    });

    it("cancelling the prompt closes without installing", async () => {
      const installPlugin = vi
        .fn<AppState["installPlugin"]>()
        .mockResolvedValueOnce({ version: downgrade, signer: null });
      const enablePlugin = vi.fn(() => Promise.resolve());
      useAppStore.setState({ installPlugin, enablePlugin });
      render(manifest());

      await clickConfirm();
      await flush();
      await click("plugin-version-change-cancel");

      expect(installPlugin).toHaveBeenCalledTimes(1);
      expect(enablePlugin).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe("publisher-key change confirmation (#3489)", () => {
    const keyChanged: PluginSignerChange = {
      pluginId: "k8s",
      pluginName: "Kubernetes Exec",
      installedKeyId: "sha256:aaaa1111",
      incomingKeyId: "sha256:bbbb2222",
      kind: "keyChanged",
    };
    const downgrade: PluginVersionChange = {
      pluginId: "k8s",
      pluginName: "Kubernetes Exec",
      installedVersion: "1.4.0",
      incomingVersion: "1.2.0",
      kind: "downgrade",
    };

    async function flush() {
      await act(async () => {
        for (let i = 0; i < 5; i++) await Promise.resolve();
      });
    }

    function el(testId: string): HTMLElement | null {
      return document.querySelector(`[data-testid="${testId}"]`);
    }

    function click(testId: string) {
      return act(async () => {
        el(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
    }

    it("shows both fingerprints in a danger dialog and needs ack + click to confirm", async () => {
      const installPlugin = vi
        .fn<AppState["installPlugin"]>()
        .mockResolvedValueOnce({ version: null, signer: keyChanged })
        .mockResolvedValueOnce(null);
      const enablePlugin = vi.fn(() => Promise.resolve());
      useAppStore.setState({ installPlugin, enablePlugin, selectPlugin: vi.fn() });
      render(manifest(), trust({ level: "signed", keyId: "sha256:bbbb2222" }));

      await clickConfirm();
      await flush();

      expect(installPlugin).toHaveBeenCalledTimes(1);
      expect(enablePlugin).not.toHaveBeenCalled();
      const dialog = el("plugin-signer-change-dialog");
      expect(dialog).not.toBeNull();
      expect(dialog!.textContent).toContain("The publisher key of Kubernetes Exec changed");
      expect(el("plugin-signer-change-installed-key")!.textContent).toBe("sha256:aaaa1111");
      expect(el("plugin-signer-change-incoming-key")!.textContent).toBe("sha256:bbbb2222");
      // Danger styling: danger title icon and a danger confirm button.
      expect(el("plugin-signer-change-title-icon")!.className).toContain("--danger");
      // No version section when only the signer changed.
      expect(el("plugin-signer-change-version")).toBeNull();

      // Confirm is disabled until the acknowledgement is ticked…
      const confirm = el("plugin-signer-change-confirm") as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      // …and Enter never confirms.
      act(() => {
        el("plugin-signer-change-ack")!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
        );
      });
      await flush();
      expect(installPlugin).toHaveBeenCalledTimes(1);

      await click("plugin-signer-change-ack");
      expect((el("plugin-signer-change-confirm") as HTMLButtonElement).disabled).toBe(false);
      act(() => {
        el("plugin-signer-change-ack")!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
        );
      });
      await flush();
      expect(installPlugin).toHaveBeenCalledTimes(1);

      await click("plugin-signer-change-confirm");
      await flush();
      expect(installPlugin).toHaveBeenCalledTimes(2);
      expect(installPlugin).toHaveBeenLastCalledWith(
        "/tmp/k8s-exec-1.2.0.termihub-plugin",
        false,
        false,
        { confirmSignerChange: true, confirmVersionChange: false }
      );
      expect(enablePlugin).toHaveBeenCalledWith("k8s");
      expect(onClose).toHaveBeenCalled();
    });

    it("combines a key change with a downgrade in one dialog and confirms both", async () => {
      const installPlugin = vi
        .fn<AppState["installPlugin"]>()
        .mockResolvedValueOnce({ version: downgrade, signer: keyChanged })
        .mockResolvedValueOnce(null);
      useAppStore.setState({
        installPlugin,
        enablePlugin: vi.fn(() => Promise.resolve()),
        selectPlugin: vi.fn(),
      });
      render(manifest(), trust({ level: "signed", keyId: "sha256:bbbb2222" }));

      await clickConfirm();
      await flush();

      // One dialog, not the plain version prompt.
      expect(el("plugin-version-change-dialog")).toBeNull();
      expect(el("plugin-signer-change-version")!.textContent).toContain(
        "Replace Kubernetes Exec 1.4.0 with older 1.2.0?"
      );

      await click("plugin-signer-change-ack");
      await click("plugin-signer-change-confirm");
      await flush();
      expect(installPlugin).toHaveBeenLastCalledWith(
        "/tmp/k8s-exec-1.2.0.termihub-plugin",
        false,
        false,
        { confirmSignerChange: true, confirmVersionChange: true }
      );
    });

    it("words a removed signature strongly and shows the package as unsigned", async () => {
      const installPlugin = vi.fn<AppState["installPlugin"]>().mockResolvedValueOnce({
        version: null,
        signer: { ...keyChanged, incomingKeyId: null, kind: "signatureRemoved" },
      });
      useAppStore.setState({ installPlugin, enablePlugin: vi.fn(() => Promise.resolve()) });
      render(manifest());

      await clickConfirm();
      await flush();

      expect(el("plugin-signer-change-dialog")!.textContent).toContain(
        "Kubernetes Exec is no longer signed"
      );
      expect(el("plugin-signer-change-message")!.textContent).toContain(
        "strong sign that this package did not come from the original publisher"
      );
      expect(el("plugin-signer-change-incoming-key")!.textContent).toContain("unsigned");
    });

    it("cancelling closes without re-issuing the install", async () => {
      const installPlugin = vi
        .fn<AppState["installPlugin"]>()
        .mockResolvedValueOnce({ version: null, signer: keyChanged });
      const enablePlugin = vi.fn(() => Promise.resolve());
      useAppStore.setState({ installPlugin, enablePlugin });
      render(manifest());

      await clickConfirm();
      await flush();
      await click("plugin-signer-change-cancel");

      expect(installPlugin).toHaveBeenCalledTimes(1);
      expect(enablePlugin).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe("supported platforms (#3507)", () => {
    const LIBS = {
      "aarch64-apple-darwin": "backend/aarch64-apple-darwin/libk8s.dylib",
      "x86_64-pc-windows-msvc": "backend/x86_64-pc-windows-msvc/k8s.dll",
      "x86_64-unknown-linux-gnu": "backend/x86_64-unknown-linux-gnu/libk8s.so",
    };

    function multiPlatform(libraries: Record<string, string> = LIBS): PluginManifest {
      return manifest({
        extensions: {
          terminalBackend: {
            connectionType: "k8s-exec",
            displayName: "Kubernetes Exec",
            configSchema: {},
            libraries,
          },
        },
      });
    }

    function renderWithPlatform(
      m: PluginManifest,
      hostPlatform: string | null,
      platformSupported = true
    ) {
      act(() =>
        root.render(
          withTooltip(
            React.createElement(PluginInstallDialog, {
              filePath: "/tmp/k8s.termihub-plugin",
              manifest: m,
              trust: trust(),
              hostPlatform,
              platformSupported,
              onClose,
            })
          )
        )
      );
    }

    const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);

    it("lists every shipped platform by friendly name and marks this computer", () => {
      renderWithPlatform(multiPlatform(), "aarch64-apple-darwin");
      const items = Array.from(
        document.querySelectorAll('[data-testid="plugin-install-platforms"] li')
      ).map((li) => li.getAttribute("data-testid"));
      expect(items).toEqual([
        "plugin-install-platform-x86_64-unknown-linux-gnu",
        "plugin-install-platform-aarch64-apple-darwin",
        "plugin-install-platform-x86_64-pc-windows-msvc",
      ]);
      const mac = q("plugin-install-platform-aarch64-apple-darwin")!;
      expect(mac.textContent).toContain("macOS (Apple Silicon)");
      expect(mac.textContent).toContain("This computer");
      expect(q("plugin-install-platform-x86_64-pc-windows-msvc")?.textContent).toContain(
        "Windows x64"
      );
      expect(
        document.querySelectorAll('[data-testid="plugin-install-platform-current"]')
      ).toHaveLength(1);
      expect(q("plugin-install-platform-unavailable")).toBeNull();
      expect(q("plugin-install-confirm")).not.toBeNull();
    });

    it("shows an unknown triple raw and marks nothing when the host is unknown", () => {
      renderWithPlatform(
        multiPlatform({ "riscv64gc-unknown-linux-gnu": "backend/riscv/libk8s.so" }),
        null
      );
      expect(q("plugin-install-platform-riscv64gc-unknown-linux-gnu")?.textContent).toContain(
        "riscv64gc-unknown-linux-gnu"
      );
      expect(q("plugin-install-platform-current")).toBeNull();
    });

    it("labels a legacy single-platform package as current platform only", () => {
      renderWithPlatform(manifest(), "aarch64-apple-darwin");
      expect(q("plugin-install-platforms-legacy")?.textContent).toBe(
        "Current platform only (legacy package)"
      );
    });

    it("shows no platform list for a non-native plugin", () => {
      renderWithPlatform(
        manifest({ extensions: { theme: { themes: [{ id: "t", name: "T", file: "t.json" }] } } }),
        "aarch64-apple-darwin"
      );
      expect(q("plugin-install-platforms")).toBeNull();
    });

    it("explains a package that does not support this computer and offers no install", () => {
      renderWithPlatform(
        multiPlatform({
          "x86_64-pc-windows-msvc": LIBS["x86_64-pc-windows-msvc"],
          "x86_64-unknown-linux-gnu": LIBS["x86_64-unknown-linux-gnu"],
        }),
        "aarch64-apple-darwin",
        false
      );
      const banner = q("plugin-install-platform-unavailable")!;
      expect(banner.textContent).toContain("Not available for this computer");
      expect(banner.textContent).toContain("not for macOS (Apple Silicon)");
      expect(q("plugin-install-platform-x86_64-pc-windows-msvc")?.textContent).toContain(
        "Windows x64"
      );
      expect(q("plugin-install-platform-x86_64-unknown-linux-gnu")?.textContent).toContain(
        "Linux x64"
      );
      expect(q("plugin-install-platform-current")).toBeNull();
      // Neither the install action nor the trust banner / native warning are offered.
      expect(q("plugin-install-confirm")).toBeNull();
      expect(q("plugin-install-trust-untrusted")).toBeNull();
      expect(q("plugin-install-native-warning")).toBeNull();
      act(() => {
        q("plugin-install-close")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(onClose).toHaveBeenCalled();
    });
  });
});
