/**
 * Tests for read-only folders (`filesystemReadPaths`, #7698) in the install
 * dialog: a folder the plugin may only read is labelled read-only, apart from
 * the folders it may also write, and the filesystem permission says what it
 * grants. The update access diff lists an added read-only folder as such.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { PluginAccessDiff, PluginManifest, PluginTrustInfo } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { PluginInstallDialog } from "./PluginInstallDialog";
import { PluginAccessDiffSection } from "./PluginAccessDiffSection";
import { accessDiffAddsAccess, accessDiffIsEmpty } from "./pluginAccessDiff";
import { filesystemPermissionDescription } from "./pluginPresentation";

const LOGS = "/var/log/acme";
const OUT = "/Users/someone/acme-out";

function manifest(filesystemPaths?: string[], filesystemReadPaths?: string[]): PluginManifest {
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
    filesystemReadPaths,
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

let container: HTMLDivElement;
let root: Root;

function render(element: React.ReactElement) {
  act(() => root.render(withTooltip(element)));
}

function renderDialog(m: PluginManifest) {
  render(
    React.createElement(PluginInstallDialog, {
      filePath: "/tmp/acme.termihub-plugin",
      manifest: m,
      trust: TRUST,
      onClose: vi.fn(),
    })
  );
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const allByTestId = (id: string) => Array.from(document.querySelectorAll(`[data-testid="${id}"]`));

describe("read-only plugin folders (#7698)", () => {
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

  it("labels a folder the plugin may only read as read-only", () => {
    renderDialog(manifest(undefined, [LOGS]));

    const list = byTestId("plugin-install-filesystem-paths");
    expect(list?.textContent).toContain(LOGS);
    const readOnly = allByTestId("plugin-install-filesystem-paths-read-only");
    expect(readOnly).toHaveLength(1);
    expect(readOnly[0].textContent).toContain(LOGS);
    expect(readOnly[0].textContent).toContain("Read-only");
    const perm = byTestId("plugin-install-perm-filesystem");
    expect(perm?.textContent).toContain("read files in the declared folders");
    expect(perm?.textContent).not.toContain("write");
  });

  it("keeps read-write and read-only folders apart", () => {
    renderDialog(manifest([OUT], [LOGS]));

    const readOnly = allByTestId("plugin-install-filesystem-paths-read-only");
    expect(readOnly).toHaveLength(1);
    expect(readOnly[0].textContent).toContain(LOGS);
    expect(readOnly[0].textContent).not.toContain(OUT);
    const readWrite = allByTestId("plugin-install-filesystem-paths-read-write");
    expect(readWrite).toHaveLength(1);
    expect(readWrite[0].textContent).toContain(OUT);
    expect(readWrite[0].textContent).not.toContain("Read-only");
  });

  it("describes the filesystem permission by what the folders grant", () => {
    expect(filesystemPermissionDescription(1, 0)).toBe(
      "read and write files in the declared folders"
    );
    expect(filesystemPermissionDescription(0, 2)).toBe("read files in the declared folders");
    expect(filesystemPermissionDescription(1, 1)).toBe(
      "read files in the declared folders, and write files in those not marked read-only"
    );
  });

  it("lists an added read-only folder in the update access diff", () => {
    const diff: PluginAccessDiff = {
      added: {
        permissions: [],
        filesystemPaths: [],
        filesystemReadPaths: [{ declared: LOGS, folder: LOGS }],
      },
      removed: { permissions: [], filesystemPaths: [] },
      connectionPolicy: null,
    };
    expect(accessDiffIsEmpty(diff)).toBe(false);
    expect(accessDiffAddsAccess(diff)).toBe(true);

    render(
      React.createElement(PluginAccessDiffSection, {
        diff,
        installedVersion: "1.0.0",
        incomingVersion: "1.1.0",
      })
    );
    const row = byTestId("plugin-install-access-added-read-path");
    expect(row?.textContent).toContain("Read-only folder");
    expect(row?.textContent).toContain(LOGS);
  });
});
