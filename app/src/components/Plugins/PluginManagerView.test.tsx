/**
 * Tests for the Plugins sidebar view (#1997): the installed list rendering,
 * per-plugin state dots, search filtering, row selection dispatch, and the
 * install-from-file → validate → dialog flow. The store is driven directly
 * (real slice, overridden actions) and the Tauri file picker + validate command
 * are mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import React from "react";
import { useAppStore } from "@/store/appStore";
import type { InstalledPlugin, PluginState } from "@/types/plugin";
import { withTooltip } from "@/test/tooltip";
import { usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import { ToastProvider, toast } from "@/components/ui";
import { PluginManagerView } from "./PluginManagerView";

const openMock = vi.fn();
const validateMock = vi.fn();
const assessTrustMock = vi.fn();
const checkUpdatesMock = vi.fn();
const fetchIndexMock = vi.fn();

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...a: unknown[]) => openMock(...a) }));
vi.mock("@/services/api", () => ({
  previewPlugin: (...a: unknown[]) => validateMock(...a),
  assessPluginTrust: (...a: unknown[]) => assessTrustMock(...a),
  checkPluginUpdates: (...a: unknown[]) => checkUpdatesMock(...a),
  fetchPluginIndex: (...a: unknown[]) => fetchIndexMock(...a),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

function plugin(id: string, name: string, version: string, state: PluginState): InstalledPlugin {
  return {
    manifest: {
      id,
      name,
      version,
      author: "author",
      description: "desc",
      license: "MIT",
      apiVersion: "1.0",
      platforms: ["macos"],
      permissions: ["terminal", "network"],
      extensions: {
        terminalBackend: { connectionType: id, displayName: name, configSchema: {} },
      },
    },
    state,
    errorMessage: state === "error" ? "boom" : undefined,
    installedAt: 1767225600000,
  };
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

function render() {
  act(() => root.render(withTooltip(React.createElement(PluginManagerView))));
}

describe("PluginManagerView (#1997)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    usePluginUpdateStore.setState({
      entries: {},
      checkingAll: false,
      lastCheckedAt: null,
      indexOffers: {},
      checkingIndex: false,
      indexError: null,
    });
    checkUpdatesMock.mockReset();
    fetchIndexMock.mockReset();
    fetchIndexMock.mockResolvedValue({
      url: "https://idx",
      isDefault: true,
      signature: "verified",
      entries: [],
    });
    openMock.mockReset();
    validateMock.mockReset();
    assessTrustMock.mockReset();
    // Default: an unsigned (untrusted) package, so the dialog opens normally.
    assessTrustMock.mockResolvedValue({
      level: "untrusted",
      warning: "Untrusted source.",
      keyId: null,
      publisher: null,
      publicKey: null,
      requiresAcceptance: true,
      isBlocked: false,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("renders each installed plugin on the shared tree row, its state the one mark (#8147)", () => {
    useAppStore.setState({
      plugins: [
        plugin("k8s", "Kubernetes Exec", "1.2.0", "active"),
        plugin("logcol", "Log Colorizer", "0.3.0", "disabled"),
        plugin("aws", "AWS CloudShell", "0.9.0", "error"),
      ],
    });
    render();

    const row = (id: string) =>
      container.querySelector<HTMLElement>(`[data-testid="plugin-row-${id}"]`)!;
    const mark = (id: string) =>
      container.querySelector<HTMLElement>(`[data-testid="plugin-marker-${id}"]`);
    // One line: the name only; no dot before the icon, no description line.
    expect(row("k8s").closest(".tree-list-row")).not.toBeNull();
    expect(row("k8s").textContent).toBe("Kubernetes Exec");
    expect(container.querySelector('[data-testid^="plugin-state-dot-"]')).toBeNull();
    expect(container.querySelector('[data-testid^="plugin-description-"]')).toBeNull();
    // Its state, description, type, version with author and id are its
    // tooltip, in the shared recipe (#8199).
    expect(row("k8s").getAttribute("aria-description")).toBe(
      "On\ndesc\nTerminal backend\nVersion 1.2.0 · By author\nID k8s"
    );
    // An enabled plugin shows no mark; a disabled one "Off", a failed one the
    // error icon; the mark's own name says the state.
    expect(mark("k8s")).toBeNull();
    expect(mark("logcol")?.textContent).toBe("Off");
    expect(mark("logcol")?.getAttribute("aria-label")).toBe("Off");
    expect(row("logcol").getAttribute("aria-label")).toBe("Log Colorizer, Off");
    expect(mark("aws")?.getAttribute("aria-label")).toBe("Error");
    expect(mark("aws")?.classList.contains("tree-row-mark--error")).toBe(true);
    // One list, no section header (#8162), as Recent and Workspaces.
    expect(container.querySelector(".sidebar-section-header")).toBeNull();
  });

  it("tells a plugin the host switched off after crashes from one the user switched off (#8176)", () => {
    useAppStore.setState({
      plugins: [
        plugin("logcol", "Log Colorizer", "0.3.0", "disabled"),
        {
          ...plugin("sysl", "Syslog Highlighter", "0.3.0", "disabled"),
          errorMessage: "Disabled after 3 crashes",
        },
      ],
    });
    render();
    const mark = (id: string) =>
      container.querySelector<HTMLElement>(`[data-testid="plugin-marker-${id}"]`)!;
    expect(mark("logcol").textContent).toBe("Off");
    expect(mark("logcol").classList.contains("tree-row-mark--muted")).toBe(true);
    // Its own word, in the failure colour (#8286), and why in the list's words.
    expect(mark("sysl").textContent).toBe("Crashed");
    expect(mark("sysl").classList.contains("tree-row-mark--error")).toBe(true);
    expect(mark("sysl").getAttribute("aria-label")).toBe("Crashed · Switched off after 3 crashes");
    expect(container.textContent).not.toMatch(/Disabled|Enabled/);
  });

  it("gives an Off plugin its Switch on as the row's one hover action (#8176)", async () => {
    const enablePlugin = vi.fn().mockResolvedValue(undefined);
    useAppStore.setState({
      enablePlugin,
      plugins: [
        plugin("k8s", "Kubernetes Exec", "1.2.0", "active"),
        plugin("logcol", "Log Colorizer", "0.3.0", "disabled"),
        plugin("aws", "AWS CloudShell", "0.9.0", "error"),
      ],
    });
    render();
    const action = (id: string) =>
      container.querySelector<HTMLElement>(`[data-testid="plugin-switch-on-${id}"]`);
    // An On plugin needs none; a failed one retries from its menu.
    expect(action("k8s")).toBeNull();
    expect(action("aws")).toBeNull();
    const on = action("logcol")!;
    // The same slot and reveal as every row's action (a schedule's Switch on).
    expect(on.classList.contains("connection-tree__connect")).toBe(true);
    expect(on.getAttribute("aria-label")).toBe("Switch on Log Colorizer");
    await act(async () => on.click());
    expect(enablePlugin).toHaveBeenCalledWith("logcol");
  });

  describe("nothing installed (#6476)", () => {
    it("says what plugins are and offers both install routes", () => {
      render();
      const empty = container.querySelector('[data-testid="plugin-list-empty"]')!;
      expect(empty.textContent).toContain("No plugins yet");
      expect(empty.textContent).toContain("Plugins add connection types and tools.");
      expect(empty.querySelector('[data-testid="plugin-browse"]')?.textContent).toBe(
        "Browse plugins…"
      );
      expect(empty.querySelector('[data-testid="plugin-install-from-file"]')?.textContent).toBe(
        "Install from file…"
      );
    });

    it("shows no search box and no toolbar over the empty list", () => {
      render();
      expect(container.querySelector('[data-testid="plugin-search"]')).toBeNull();
      expect(container.querySelector(".sidebar-toolbar")).toBeNull();
      // Each action exists once.
      expect(container.querySelectorAll('[data-testid="plugin-browse"]')).toHaveLength(1);
      expect(container.querySelectorAll('[data-testid="plugin-install-from-file"]')).toHaveLength(
        1
      );
    });

    it("opens Settings ▸ Plugins at Browse plugins in one click", () => {
      const openSettingsTab = vi.fn();
      useAppStore.setState({ openSettingsTab });
      render();
      act(() => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="plugin-browse"]')!
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(openSettingsTab).toHaveBeenCalledWith({
        category: "plugins",
        section: "plugin-browse",
        // #9848: the click is the request to fetch the index.
        browsePlugins: true,
      });
    });
  });

  it("labels every toolbar action in full, Browse plugins… first (#8160)", () => {
    useAppStore.setState({ plugins: [plugin("k8s", "Kubernetes Exec", "1.2.0", "active")] });
    render();
    const toolbar = container.querySelector(".sidebar-toolbar")!;
    const texts = Array.from(toolbar.querySelectorAll("button"))
      .filter((b) => !b.closest(".ui-toolbar__measure"))
      .map((b) => b.textContent);
    expect(texts).toEqual(["Browse plugins…", "Install from file…", "Check for updates"]);
  });

  it("keeps both install routes in the toolbar above the search once plugins are installed (#6476, #7904)", () => {
    useAppStore.setState({ plugins: [plugin("k8s", "Kubernetes Exec", "1.2.0", "active")] });
    render();
    const toolbar = container.querySelector(".sidebar-toolbar")!;
    expect(toolbar.querySelector('[data-testid="plugin-browse"]')).not.toBeNull();
    expect(toolbar.querySelector('[data-testid="plugin-install-from-file"]')).not.toBeNull();
    expect(toolbar.querySelector('[data-testid="plugin-check-updates"]')).not.toBeNull();
    const search = container.querySelector('[data-testid="plugin-search"]')!;
    expect(toolbar.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(search.getAttribute("placeholder")).toBe("Search plugins");
  });

  it("says why and how many matched, as every sidebar search (#8570)", () => {
    useAppStore.setState({
      plugins: [
        plugin("k8s", "Kubernetes Exec", "1.2.0", "active"),
        plugin("aws", "AWS Tools", "1.0.0", "active"),
      ],
    });
    render();
    const search = container.querySelector<HTMLInputElement>('[data-testid="plugin-search"]')!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(search, "kube");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const count = container.querySelector('[data-testid="plugin-search-count"]');
    expect(count?.textContent).toBe("1 match");
    // The name matched: no second line under it.
    expect(container.querySelector('[data-testid="search-hit-plugin-row-k8s"]')).toBeNull();
  });

  it("says no plugin matches, with its own test id and Clear search (#7904)", () => {
    useAppStore.setState({ plugins: [plugin("k8s", "Kubernetes Exec", "1.2.0", "active")] });
    render();
    const search = container.querySelector<HTMLInputElement>('[data-testid="plugin-search"]')!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(search, "zzz");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="plugin-list-empty"]')).toBeNull();
    const none = container.querySelector('[data-testid="plugin-list-no-results"]')!;
    expect(none.querySelector(".ui-empty__title")?.textContent).toBe("No plugins match “zzz”.");
    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="plugin-clear-search"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="plugin-row-k8s"]')).not.toBeNull();
  });

  it("filters the list by the search query", async () => {
    useAppStore.setState({
      plugins: [
        plugin("k8s", "Kubernetes Exec", "1.2.0", "active"),
        plugin("logcol", "Log Colorizer", "0.3.0", "disabled"),
      ],
    });
    render();

    const search = container.querySelector<HTMLInputElement>('[data-testid="plugin-search"]')!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(search, "color");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(container.querySelector('[data-testid="plugin-row-logcol"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="plugin-row-k8s"]')).toBeNull();
    // A search adds no section header over the one list (#8162).
    expect(container.querySelector(".sidebar-section-header")).toBeNull();
  });

  it("finds a plugin by its description (#5789)", () => {
    const pods = plugin("k8s", "Kubernetes Exec", "1.2.0", "active");
    pods.manifest.description = "Shells into pods";
    useAppStore.setState({ plugins: [pods, plugin("logcol", "Log Colorizer", "0.3.0", "active")] });
    render();
    const search = container.querySelector<HTMLInputElement>('[data-testid="plugin-search"]')!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(search, "pods");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="plugin-row-k8s"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="plugin-row-logcol"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="plugin-row-k8s"]')?.getAttribute("aria-description")
    ).toMatch(/^On\nShells into pods\n/);
  });

  it("clears the query and restores the full list via the SearchInput clear button", () => {
    useAppStore.setState({
      plugins: [
        plugin("k8s", "Kubernetes Exec", "1.2.0", "active"),
        plugin("logcol", "Log Colorizer", "0.3.0", "disabled"),
      ],
    });
    render();

    const search = container.querySelector<HTMLInputElement>('[data-testid="plugin-search"]')!;
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(search, "color");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Only the matching row is shown, and the clear button is now present.
    expect(container.querySelector('[data-testid="plugin-row-k8s"]')).toBeNull();
    const clear = container.querySelector<HTMLButtonElement>(".ui-search-input__clear")!;
    expect(clear).not.toBeNull();

    act(() => clear.click());

    // Clearing restores the full list.
    expect(container.querySelector('[data-testid="plugin-row-k8s"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="plugin-row-logcol"]')).not.toBeNull();
    expect(container.querySelector(".ui-search-input__clear")).toBeNull();
  });

  it("dispatches selectPlugin when a row is clicked", () => {
    const selectPlugin = vi.fn();
    useAppStore.setState({
      plugins: [plugin("k8s", "Kubernetes Exec", "1.2.0", "active")],
      selectPlugin,
    });
    render();

    act(() => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="plugin-row-k8s"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(selectPlugin).toHaveBeenCalledWith("k8s");
  });

  it("validates a picked package and opens the install dialog", async () => {
    openMock.mockResolvedValue("/tmp/k8s-exec-1.2.0.termihub-plugin");
    validateMock.mockResolvedValue({
      manifest: plugin("k8s", "Kubernetes Exec", "1.2.0", "installed").manifest,
      hostPlatform: "aarch64-apple-darwin",
      platformSupported: true,
    });
    render();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="plugin-install-from-file"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(validateMock).toHaveBeenCalledWith("/tmp/k8s-exec-1.2.0.termihub-plugin");
    expect(document.querySelector('[data-testid="plugin-install-dialog"]')).not.toBeNull();
  });

  it("opens the dialog with a not-available explanation for another platform's package", async () => {
    openMock.mockResolvedValue("/tmp/k8s-exec-1.2.0.termihub-plugin");
    const manifest = plugin("k8s", "Kubernetes Exec", "1.2.0", "installed").manifest;
    manifest.extensions.terminalBackend!.libraries = {
      "x86_64-unknown-linux-gnu": "backend/x86_64-unknown-linux-gnu/libk8s.so",
    };
    validateMock.mockResolvedValue({
      manifest,
      hostPlatform: "aarch64-apple-darwin",
      platformSupported: false,
    });
    render();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="plugin-install-from-file"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    const unavailable = document.querySelector(
      '[data-testid="plugin-install-platform-unavailable"]'
    );
    expect(unavailable?.textContent).toContain("macOS (Apple Silicon)");
    expect(
      document.querySelector('[data-testid="plugin-install-platform-x86_64-unknown-linux-gnu"]')
        ?.textContent
    ).toContain("Linux x64");
    expect(document.querySelector('[data-testid="plugin-install-confirm"]')).toBeNull();
  });

  it("does nothing when the file picker is cancelled", async () => {
    openMock.mockResolvedValue(null);
    render();

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="plugin-install-from-file"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(validateMock).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="plugin-install-dialog"]')).toBeNull();
  });

  /**
   * #4812: a preview that resolves at once used to leave "Validating plugin…"
   * stuck over the install dialog — sonner dropped the dismiss because it
   * landed before the loading toast mounted. Frames run as microtasks here so
   * a dismiss always beats the toast's mount timer, as it can in a browser.
   */
  describe("validating toast with an instant preview (#4812)", () => {
    let toastRoot: Root;
    let toastContainer: HTMLDivElement;

    beforeEach(() => {
      vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
        queueMicrotask(() => cb(0));
        return 0;
      });
      toastContainer = document.createElement("div");
      document.body.appendChild(toastContainer);
      toastRoot = createRoot(toastContainer);
      act(() => toastRoot.render(React.createElement(ToastProvider)));
      openMock.mockResolvedValue("/tmp/k8s-exec-1.2.0.termihub-plugin");
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      toast.dismiss();
      act(() => toastRoot.unmount());
      toastContainer.remove();
    });

    async function settle() {
      for (let i = 0; i < 12; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(25);
        });
      }
    }

    async function pickFile() {
      render();
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="plugin-install-from-file"]')!
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await settle();
    }

    const validatingToast = () =>
      Array.from(document.querySelectorAll("[data-sonner-toast]")).find((el) =>
        (el.textContent ?? "").includes("Validating plugin")
      );

    it("clears the validating toast when the preview resolves at once", async () => {
      validateMock.mockResolvedValue({
        manifest: plugin("k8s", "Kubernetes Exec", "1.2.0", "installed").manifest,
        hostPlatform: "aarch64-apple-darwin",
        platformSupported: true,
      });
      await pickFile();

      expect(document.querySelector('[data-testid="plugin-install-dialog"]')).not.toBeNull();
      expect(validatingToast()).toBeUndefined();
    });

    it("resolves the validating toast into the error when the preview fails at once", async () => {
      validateMock.mockRejectedValue(new Error("bad manifest"));
      await pickFile();

      expect(document.querySelector('[data-testid="plugin-install-dialog"]')).toBeNull();
      expect(validatingToast()).toBeUndefined();
      expect(document.querySelector('[data-sonner-toast][data-type="loading"]')).toBeNull();
      expect(document.body.textContent).toContain("Couldn't read the plugin package");
      expect(document.body.textContent).toContain("bad manifest");
    });

    it("leaves no toast behind when the install dialog is cancelled", async () => {
      validateMock.mockResolvedValue({
        manifest: plugin("k8s", "Kubernetes Exec", "1.2.0", "installed").manifest,
        hostPlatform: "aarch64-apple-darwin",
        platformSupported: true,
      });
      await pickFile();

      await act(async () => {
        document
          .querySelector<HTMLButtonElement>('[data-testid="plugin-install-cancel"]')!
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await settle();

      expect(document.querySelector('[data-testid="plugin-install-dialog"]')).toBeNull();
      expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    });
  });

  describe("update check", () => {
    function updatable(id: string, version: string): InstalledPlugin {
      const p = plugin(id, id, version, "active");
      p.manifest.updateUrl = `https://example.com/${id}/update.json`;
      return p;
    }

    it("hides the check button when no plugin is installed", () => {
      useAppStore.setState({ plugins: [] });
      render();
      expect(container.querySelector('[data-testid="plugin-check-updates"]')).toBeNull();
    });

    it("badges a plugin without an updateUrl that the plugin index offers an update for", async () => {
      useAppStore.setState({ plugins: [plugin("k8s", "Kubernetes Exec", "1.2.0", "active")] });
      checkUpdatesMock.mockResolvedValue([]);
      fetchIndexMock.mockResolvedValue({
        url: "https://idx",
        isDefault: true,
        signature: "verified",
        entries: [
          {
            entry: {
              id: "k8s",
              name: "Kubernetes Exec",
              description: "d",
              author: "a",
              version: "1.3.0",
              minHostAbi: "1.0",
              native: false,
              packages: [{ platforms: ["any"], url: "https://e/k.zip", sha256: "0".repeat(64) }],
            },
            abiCompatible: true,
            hostAbi: "1.1",
            platformSupported: true,
            hostPlatform: "aarch64-apple-darwin",
            toolchain: "notApplicable",
            installedVersion: "1.2.0",
            installStatus: "updateAvailable",
            installable: true,
          },
        ],
      });
      render();
      expect(container.querySelector('[data-testid="plugin-update-badge-k8s"]')).toBeNull();

      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="plugin-check-updates"]')!
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await flush();

      expect(fetchIndexMock).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-testid="plugin-update-badge-k8s"]')).not.toBeNull();
    });

    it("checks every plugin and badges the ones with an update", async () => {
      useAppStore.setState({ plugins: [updatable("a", "1.0.0"), updatable("b", "2.0.0")] });
      checkUpdatesMock.mockResolvedValue([
        {
          pluginId: "a",
          outcome: {
            pluginId: "a",
            installedVersion: "1.0.0",
            latestVersion: "1.1.0",
            status: "updateAvailable",
            downloadUrl: "https://example.com/a.termihub-plugin",
            sha256: "0".repeat(64),
            minHostAbi: "1.0",
          },
        },
        {
          pluginId: "b",
          outcome: {
            pluginId: "b",
            installedVersion: "2.0.0",
            latestVersion: "2.0.0",
            status: "upToDate",
            downloadUrl: "https://example.com/b.termihub-plugin",
            sha256: "0".repeat(64),
            minHostAbi: "1.0",
          },
        },
      ]);
      render();
      expect(container.querySelector('[data-testid="plugin-update-badge-a"]')).toBeNull();

      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="plugin-check-updates"]')!
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await flush();

      expect(checkUpdatesMock).toHaveBeenCalledWith(undefined);
      expect(container.querySelector('[data-testid="plugin-update-badge-a"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="plugin-update-badge-b"]')).toBeNull();
    });

    function checked(id: string, version: string) {
      return {
        pluginId: id,
        outcome: {
          pluginId: id,
          installedVersion: version,
          latestVersion: "9.0.0",
          status: "updateAvailable",
          downloadUrl: `https://example.com/${id}.termihub-plugin`,
          sha256: "0".repeat(64),
          minHostAbi: "1.0",
        },
      };
    }

    async function clickCheck() {
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-testid="plugin-check-updates"]')!
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await flush();
      await flush();
    }

    it("names the failed plugins and offers Retry, even when an update was found (#7160)", async () => {
      const failure = vi.spyOn(toast, "failure");
      useAppStore.setState({
        plugins: [updatable("a", "1.0.0"), updatable("b", "2.0.0"), updatable("c", "3.0.0")],
      });
      checkUpdatesMock.mockResolvedValue([
        checked("a", "1.0.0"),
        { pluginId: "b", error: "server returned 404" },
        { pluginId: "c", error: "server returned 404" },
      ]);
      render();

      await clickCheck();

      expect(container.querySelector('[data-testid="plugin-update-badge-a"]')).not.toBeNull();
      expect(failure).toHaveBeenCalledTimes(1);
      const call = failure.mock.calls[0][0];
      expect(call.title).toBe("Couldn't check “b” and “c” for updates");
      expect(call.reason).toBe("server returned 404");
      expect(call.retry).toBeTypeOf("function");

      // A failed row carries a red dot; the others do not.
      const failedDot = container.querySelector<HTMLElement>(
        '[data-testid="plugin-update-failed-b"]'
      )!;
      expect(failedDot.getAttribute("aria-label")).toBe("Update check failed");
      expect(container.querySelector('[data-testid="plugin-update-failed-c"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="plugin-update-failed-a"]')).toBeNull();

      // Retry checks again; a clean check clears the row marks.
      checkUpdatesMock.mockResolvedValue([
        checked("a", "1.0.0"),
        checked("b", "2.0.0"),
        checked("c", "3.0.0"),
      ]);
      await act(async () => {
        call.retry!();
      });
      await flush();
      await flush();
      expect(checkUpdatesMock).toHaveBeenCalledTimes(2);
      expect(container.querySelector('[data-testid="plugin-update-failed-b"]')).toBeNull();
      failure.mockRestore();
    });

    it("names the first three failed plugins, then how many more, without a mixed reason (#7160)", async () => {
      const failure = vi.spyOn(toast, "failure");
      const ids = ["a", "b", "c", "d", "e"];
      useAppStore.setState({ plugins: ids.map((id) => updatable(id, "1.0.0")) });
      checkUpdatesMock.mockResolvedValue(
        ids.map((id, i) => ({ pluginId: id, error: i === 0 ? "timed out" : "server returned 500" }))
      );
      render();

      await clickCheck();

      const call = failure.mock.calls[0][0];
      expect(call.title).toBe("Couldn't check “a”, “b”, “c” and 2 more for updates");
      expect(call.reason).toBeUndefined();
      failure.mockRestore();
    });
  });

  it("names the row's state mark and type icon for screen readers (#5931, #8147)", () => {
    useAppStore.setState({
      plugins: [
        plugin("k8s", "Kubernetes Exec", "1.2.0", "active"),
        plugin("logcol", "Log Colorizer", "0.3.0", "disabled"),
        plugin("aws", "AWS CloudShell", "0.9.0", "error"),
      ],
    });
    render();

    for (const [id, word] of [
      ["logcol", "Off"],
      ["aws", "Error"],
    ] as const) {
      const mark = container.querySelector<HTMLElement>(`[data-testid="plugin-marker-${id}"]`)!;
      expect(mark.getAttribute("role")).toBe("img");
      expect(mark.getAttribute("aria-label")).toBe(word);
    }

    const icon = container.querySelector<HTMLElement>('[data-testid="plugin-type-icon-k8s"]')!;
    expect(icon.getAttribute("role")).toBe("img");
    expect(icon.getAttribute("aria-label")).toBe("Terminal backend");
    // No native title: the row's styled tooltip names the type (#8147).
    expect(icon.hasAttribute("title")).toBe(false);
    expect(container.querySelector('[data-testid="plugin-row-k8s"]')!.textContent).toBe(
      "Kubernetes Exec"
    );
  });
});
