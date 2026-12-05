/**
 * Tests for the install dialog's identity-first layout and wording (#6475):
 * the plugin's name, version (or from → to) and publisher come before any
 * trust question, the title says install, update or reinstall, the button
 * labels name their effect without the checkbox, and the call-outs are in
 * priority order (added access, provenance, sandbox note).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { PluginAccessDiff, PluginManifest, PluginTrustInfo } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import {
  PluginInstallDialog,
  installButtonLabel,
  pluginInstallKind,
  type PluginInstallDialogProps,
} from "./PluginInstallDialog";

function manifest(version = "2.0.0"): PluginManifest {
  return {
    id: "k8s",
    name: "Kubernetes Exec",
    version,
    author: "k8s-contrib",
    description: "desc",
    license: "MIT",
    apiVersion: "1.0",
    platforms: ["macos"],
    permissions: ["terminal", "filesystem"],
    extensions: {
      terminalBackend: {
        connectionType: "k8s-exec",
        displayName: "Kubernetes Exec",
        configSchema: {},
      },
    },
  };
}

function trust(level: PluginTrustInfo["level"]): PluginTrustInfo {
  return {
    level,
    warning: level === "tampered" ? "Installation is blocked." : "unverified",
    keyId: level === "untrusted" ? null : "sha256:3f1c00000000000000000000000001f2a",
    publisher: level === "verified" ? "ACME Terminals" : null,
    publicKey: null,
    requiresAcceptance: level !== "verified",
    isBlocked: level === "tampered",
  };
}

function addsAccess(): PluginAccessDiff {
  return {
    added: { permissions: ["filesystem"], filesystemPaths: [] },
    removed: { permissions: [], filesystemPaths: [] },
    connectionPolicy: null,
  };
}

let container: HTMLDivElement;
let root: Root;

function render(props: Partial<PluginInstallDialogProps> & { version?: string } = {}) {
  const { version, ...rest } = props;
  act(() =>
    root.render(
      withTooltip(
        React.createElement(PluginInstallDialog, {
          filePath: "/tmp/kube-exec-2.0.0.termihub-plugin",
          manifest: manifest(version),
          trust: trust("signed"),
          onClose: vi.fn(),
          ...rest,
        })
      )
    )
  );
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);
const title = () => document.querySelector(".ui-modal__title")?.textContent;
const confirmLabel = () => q("plugin-install-confirm")?.textContent;

/** Whether `a` comes before `b` in document order. */
function before(a: Element | null, b: Element | null): boolean {
  if (!a || !b) return false;
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe("PluginInstallDialog identity and wording (#6475)", () => {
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

  it("shows the plugin's identity before every trust and access call-out", () => {
    render({ installedVersion: "1.4.2", accessDiff: addsAccess() });
    const identity = q("plugin-install-identity");
    expect(q("plugin-install-name")!.textContent).toBe("Kubernetes Exec");
    expect(q("plugin-install-version")!.textContent).toBe("1.4.2 → 2.0.0");
    expect(q("plugin-install-publisher")!.textContent).toBe("by k8s-contrib · Terminal backend");
    expect(q("plugin-install-file")!.textContent).toBe("kube-exec-2.0.0.termihub-plugin");
    expect(before(identity, q("plugin-install-access-more"))).toBe(true);
    expect(before(identity, q("plugin-install-trust-signed"))).toBe(true);
    expect(before(identity, q("plugin-install-native-warning"))).toBe(true);
  });

  it("orders the call-outs: added access, then provenance, then the sandbox note", () => {
    render({ installedVersion: "1.4.2", accessDiff: addsAccess() });
    const more = q("plugin-install-access-more");
    const provenance = q("plugin-install-trust-signed");
    const sandbox = q("plugin-install-native-warning");
    expect(before(more, provenance)).toBe(true);
    expect(before(provenance, sandbox)).toBe(true);
    // The added access is the strongest call-out; the sandbox note is neutral.
    expect(more!.className).toContain("plugin-install__banner--emphasis");
    expect(sandbox!.className).not.toContain("plugin-install__banner");
    // Every warning keeps its text.
    expect(sandbox!.textContent).toContain("only install native plugins from sources you trust");
    expect(provenance!.textContent).toContain("Signed — new publisher");
  });

  it("shows the identity for a blocked (tampered) package too", () => {
    render({ trust: trust("tampered") });
    expect(q("plugin-install-name")!.textContent).toBe("Kubernetes Exec");
    expect(before(q("plugin-install-identity"), q("plugin-install-trust-tampered"))).toBe(true);
    expect(q("plugin-install-confirm")).toBeNull();
  });

  it("titles a fresh install, an update and a reinstall by what they do", () => {
    render({});
    expect(title()).toBe("Install Kubernetes Exec");
    render({ installedVersion: "1.4.2" });
    expect(title()).toBe("Update Kubernetes Exec");
    render({ installedVersion: "2.0.0" });
    expect(title()).toBe("Reinstall Kubernetes Exec");
  });

  it("names the effect of the signed-publisher choice in the button, not only the checkbox", () => {
    render({ installedVersion: "1.4.2" });
    expect(confirmLabel()).toBe("Update without trusting publisher");
    act(() =>
      q("plugin-install-trust-publisher")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    );
    expect(confirmLabel()).toBe("Trust publisher and update");
    expect(document.body.textContent).not.toContain("Install once");
  });
});

describe("install wording helpers (#6475)", () => {
  it("classifies install, update and reinstall", () => {
    expect(pluginInstallKind(undefined, "1.0.0")).toBe("install");
    expect(pluginInstallKind("0.9.0", "1.0.0")).toBe("update");
    expect(pluginInstallKind("1.0.0", "1.0.0")).toBe("reinstall");
  });

  it("labels every trust level in sentence case, naming the effect", () => {
    expect(installButtonLabel("verified", false, "install")).toBe("Install");
    expect(installButtonLabel("verified", false, "update")).toBe("Update");
    expect(installButtonLabel("signed", false, "install")).toBe(
      "Install without trusting publisher"
    );
    expect(installButtonLabel("signed", true, "install")).toBe("Trust publisher and install");
    expect(installButtonLabel("signed", true, "reinstall")).toBe("Trust publisher and reinstall");
    expect(installButtonLabel("untrusted", false, "install")).toBe("Install anyway");
    expect(installButtonLabel("untrusted", false, "update")).toBe("Update anyway");
    expect(installButtonLabel("tampered", false, "install")).toBe("Close");
  });
});
