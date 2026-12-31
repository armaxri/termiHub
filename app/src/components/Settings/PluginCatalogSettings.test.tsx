/**
 * PluginCatalogSettings (#6678): Settings → Plugins → Add a plugin.
 * Pins that all three routes (Browse, From file, From URL) sit side by side,
 * the index is fetched only on request, the index URL override starts folded,
 * entries show their compatibility (ABI / platform / toolchain / native) and
 * install state, search filters, and every route hands a verified package to
 * the normal install dialog (never installing directly).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastFailure } from "@/components/ui/Toast/toast";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import type { AppSettings } from "@/types/connection";
import type { InstalledPlugin, PluginIndexEntryView, PluginIndexResult } from "@/types/plugin";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BLOCKED_TONE } from "@/components/Sidebar/wordMark";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    loading: vi.fn(() => "t1"),
    dismiss: vi.fn(),
    error: vi.fn(),
    failure: vi.fn((f: ToastFailure) => failureTo(toastMock.error, f)),
    success: vi.fn(),
  },
}));
const fetchIndexMock = vi.fn();
const downloadIndexMock = vi.fn();
const downloadUrlMock = vi.fn();
const previewMock = vi.fn();
const openDialogMock = vi.fn();
const assessTrustMock = vi.fn();
const updateSettings = vi.fn((_settings: AppSettings) => Promise.resolve());
let mockSettings: AppSettings;
let mockPlugins: InstalledPlugin[];

vi.mock("@/services/api", () => ({
  fetchPluginIndex: (...a: unknown[]) => fetchIndexMock(...a),
  downloadPluginFromIndex: (...a: unknown[]) => downloadIndexMock(...a),
  downloadPluginFromUrl: (...a: unknown[]) => downloadUrlMock(...a),
  previewPlugin: (...a: unknown[]) => previewMock(...a),
  assessPluginTrust: (...a: unknown[]) => assessTrustMock(...a),
}));
vi.mock("@/services/nativeDialog", () => ({
  open: (...a: unknown[]) => openDialogMock(...a),
}));
vi.mock("@/store/useProjectedSettings", () => ({
  useProjectedSettings: (): AppSettings => mockSettings,
}));
interface FakeStoreState {
  updateSettings: (settings: AppSettings) => Promise<void>;
  updateSettingsWith: (update: (latest: AppSettings) => AppSettings) => Promise<void>;
  plugins: InstalledPlugin[];
}
// The writer resolves against the latest saved settings (#7038); here that is the
// projected snapshot, so the merged document still reaches `updateSettings`.
const updateSettingsWith = (update: (latest: AppSettings) => AppSettings) =>
  updateSettings(update(mockSettings));

vi.mock("@/store/appStore", () => ({
  useAppStore: <T,>(selector: (s: FakeStoreState) => T): T =>
    selector({ updateSettings, updateSettingsWith, plugins: mockPlugins }),
}));
const checkForUpdatesAndOpenMock = vi.fn();
vi.mock("@/components/UpdateNotification/openUpdatesPage", () => ({
  checkForUpdatesAndOpen: () => checkForUpdatesAndOpenMock(),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@/components/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui")>()),
  toast: toastMock,
}));
vi.mock("@/components/Plugins/PluginInstallDialog", () => ({
  PluginInstallDialog: (props: { filePath: string; manifest: { id: string } }) =>
    React.createElement(
      "div",
      { "data-testid": "install-dialog" },
      `${props.filePath}|${props.manifest.id}`
    ),
}));

import {
  PluginCatalogSettings,
  entryMatches,
  type PluginCatalogSettingsProps,
} from "./PluginCatalogSettings";
import { usePluginUpdateStore } from "@/plugins/pluginUpdateStore";
import { shaFieldError, urlFieldError } from "./PluginUrlInstall";

const SHA = "ab".repeat(32);

function view(
  id: string,
  overrides: Partial<PluginIndexEntryView> = {},
  entry: Partial<PluginIndexEntryView["entry"]> = {}
): PluginIndexEntryView {
  return {
    entry: {
      id,
      name: `Plugin ${id}`,
      description: `Does ${id} things`,
      author: "Jane",
      version: "1.2.0",
      minHostAbi: "1.0",
      native: false,
      packages: [{ platforms: ["any"], url: `https://e.com/${id}`, sha256: SHA }],
      ...entry,
    },
    abiCompatible: true,
    hostAbi: "1.1",
    platformSupported: true,
    hostPlatform: "aarch64-apple-darwin",
    toolchain: "notApplicable",
    installStatus: "notInstalled",
    installable: true,
    ...overrides,
  };
}

function result(entries: PluginIndexEntryView[]): PluginIndexResult {
  return { url: "https://e.com/index.json", isDefault: true, signature: "verified", entries };
}

let container: HTMLDivElement;
let root: Root;

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(props: PluginCatalogSettingsProps = {}) {
  act(() => root.render(withTooltip(<PluginCatalogSettings {...props} />)));
}

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function click(testId: string) {
  await act(async () => {
    q(testId)!.click();
  });
  await flush();
}

function type(testId: string, value: string) {
  const input = q(testId) as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("PluginCatalogSettings", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockSettings = { version: "1", externalConnectionFiles: [] } as unknown as AppSettings;
    mockPlugins = [];
    vi.clearAllMocks();
    previewMock.mockResolvedValue({
      manifest: { id: "alpha", version: "1.2.0" },
      hostPlatform: "aarch64-apple-darwin",
      platformSupported: true,
    });
    assessTrustMock.mockResolvedValue({ level: "untrusted", isBlocked: false });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("does not fetch the index until the user asks", async () => {
    render();
    await flush();
    expect(fetchIndexMock).not.toHaveBeenCalled();
    expect(q("plugin-catalog-list")).toBeNull();
    expect(container.textContent).toContain("only fetched when you");
  });

  // #9848: "Browse plugins…" already is the click, so the index loads on arrival.
  describe("opened from Browse plugins… (#9848)", () => {
    it("loads the index once on arrival and focuses the catalog search", async () => {
      fetchIndexMock.mockResolvedValueOnce(result([view("alpha"), view("beta")]));
      const onAutoBrowseDone = vi.fn();
      render({ autoBrowse: true, onAutoBrowseDone });
      expect(container.textContent).toContain("Loading plugin index…");
      await flush();
      expect(fetchIndexMock).toHaveBeenCalledTimes(1);
      expect(onAutoBrowseDone).toHaveBeenCalledTimes(1);
      expect(q("plugin-catalog-entry-alpha")).not.toBeNull();
      expect(document.activeElement).toBe(q("plugin-catalog-search"));
      // The request is consumed: re-rendering with it cleared fetches nothing more.
      render({ autoBrowse: false, onAutoBrowseDone });
      await flush();
      expect(fetchIndexMock).toHaveBeenCalledTimes(1);
    });

    it("shows the same error and Retry as a manual Browse… when the load fails", async () => {
      fetchIndexMock.mockRejectedValueOnce({ kind: "unreachable", message: "HTTP 404" });
      render({ autoBrowse: true, onAutoBrowseDone: vi.fn() });
      await flush();
      expect(q("plugin-catalog-error")).not.toBeNull();
      fetchIndexMock.mockResolvedValueOnce(result([view("alpha")]));
      await click("plugin-catalog-error-retry");
      expect(fetchIndexMock).toHaveBeenCalledTimes(2);
      expect(q("plugin-catalog-entry-alpha")).not.toBeNull();
    });

    it("does not reload an index that is already listed, only focuses its search", async () => {
      fetchIndexMock.mockResolvedValueOnce(result([view("alpha")]));
      render();
      await click("plugin-catalog-load");
      expect(fetchIndexMock).toHaveBeenCalledTimes(1);
      const onAutoBrowseDone = vi.fn();
      render({ autoBrowse: true, onAutoBrowseDone });
      await flush();
      expect(fetchIndexMock).toHaveBeenCalledTimes(1);
      expect(onAutoBrowseDone).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(q("plugin-catalog-search"));
    });

    it("does not move focus into the search after a manual Browse…", async () => {
      fetchIndexMock.mockResolvedValueOnce(result([view("alpha")]));
      render();
      await click("plugin-catalog-load");
      expect(document.activeElement).not.toBe(q("plugin-catalog-search"));
    });
  });

  it("offers Browse, From file and From URL in one row's actions (#6678, #9434)", () => {
    render();
    const routes = container.querySelector('[role="group"][aria-label="Install a plugin"]')!;
    expect(routes.classList.contains("settings-form__field-actions")).toBe(true);
    expect(Array.from(routes.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
      "Browse…",
      "From file…",
      "From URL…",
    ]);
    expect(container.textContent).toContain("Add a plugin");
  });

  it("installs from a file through the same review and install dialog (#6678)", async () => {
    openDialogMock.mockResolvedValue("/Users/ana/Downloads/alpha.termihub-plugin");
    render();
    await click("plugin-settings-install-from-file");
    expect(openDialogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: [{ name: "termiHub plugin", extensions: ["termihub-plugin"] }],
      })
    );
    expect(previewMock).toHaveBeenCalledWith("/Users/ana/Downloads/alpha.termihub-plugin");
    expect(assessTrustMock).toHaveBeenCalled();
    expect(q("install-dialog")!.textContent).toBe(
      "/Users/ana/Downloads/alpha.termihub-plugin|alpha"
    );
  });

  it("does nothing when the file picker is cancelled (#6678)", async () => {
    openDialogMock.mockResolvedValue(null);
    render();
    await click("plugin-settings-install-from-file");
    expect(previewMock).not.toHaveBeenCalled();
    expect(q("install-dialog")).toBeNull();
  });

  it("folds the index URL override until asked for (#6678)", async () => {
    render();
    const disclosure = q("plugin-catalog-url-disclosure")!;
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(q("plugin-catalog-url")).toBeNull();
    await click("plugin-catalog-url-disclosure");
    expect(q("plugin-catalog-url-disclosure")!.getAttribute("aria-expanded")).toBe("true");
    expect(q("plugin-catalog-url")).not.toBeNull();
  });

  it("shows a custom index URL unfolded, so a non-default source is visible (#6678)", () => {
    mockSettings = { ...mockSettings, pluginIndexUrl: "https://corp.example/index.json" };
    render();
    expect((q("plugin-catalog-url") as HTMLInputElement).value).toBe(
      "https://corp.example/index.json"
    );
  });

  it("opens folded controls that Settings search matched (#6678)", () => {
    render({ revealIndexUrl: true, revealUrlInstall: true });
    expect(q("plugin-catalog-url")).not.toBeNull();
    expect(q("plugin-url-install")).not.toBeNull();
  });

  it("opens the install-from-URL form from From URL… (#6678)", async () => {
    render();
    expect(q("plugin-url-install")).toBeNull();
    expect(q("plugin-url-install-toggle")!.getAttribute("aria-expanded")).toBe("false");
    await click("plugin-url-install-toggle");
    expect(q("plugin-url-install")).not.toBeNull();
    expect(q("plugin-url-install-toggle")!.getAttribute("aria-controls")).toBe(
      q("plugin-url-install")!.id
    );
  });

  it("lists entries with compatibility badges and filters by search", async () => {
    fetchIndexMock.mockResolvedValue(
      result([
        view("alpha"),
        view(
          "beta",
          {
            abiCompatible: false,
            installable: false,
            toolchain: "mismatch",
            blockedReason:
              "Needs a newer termiHub (plugin interface 2.0; this termiHub has 1.1). Update termiHub to install it.",
          },
          {
            native: true,
            minHostAbi: "2.0",
            toolchain: { rustc: "1.90.0 (abc)", panicStrategy: "unwind" },
          }
        ),
      ])
    );
    render();
    await click("plugin-catalog-load");

    expect(q("plugin-catalog-entry-alpha")).not.toBeNull();
    // All fine: no compatibility chips at all, no build jargon (#9849).
    for (const key of ["abi", "platform", "toolchain"]) {
      expect(q(`plugin-catalog-${key}-alpha`)).toBeNull();
    }
    expect(q("plugin-catalog-native-alpha")).toBeNull();
    expect((q("plugin-catalog-install-alpha") as HTMLButtonElement).disabled).toBe(false);

    expect(q("plugin-catalog-abi-beta")!.dataset.tone).toBe("blocked");
    // The sidebar Blocked mark's amber tone, not the red of a failure (#8239).
    expect(q("plugin-catalog-abi-beta")!.classList.contains("ui-badge--warning")).toBe(true);
    // Held back on this computer, not failed: the Blocked "no" sign (#8235).
    expect(q("plugin-catalog-abi-beta")!.querySelector("svg.lucide-ban")).not.toBeNull();
    expect(q("plugin-catalog-abi-beta")!.querySelector("svg.lucide-circle-alert")).toBeNull();
    // Plain words, not "ABI 2.0" / "Toolchain mismatch" (#9849).
    expect(q("plugin-catalog-abi-beta")!.textContent).toBe("Needs a newer termiHub");
    expect(q("plugin-catalog-platform-beta")).toBeNull();
    // One cause, one badge: the ABI mismatch suppresses the toolchain badge,
    // which cannot be checked meaningfully then (#9949).
    expect(q("plugin-catalog-toolchain-beta")).toBeNull();
    expect(q("plugin-catalog-native-beta")).not.toBeNull();
    // Each badge explains itself in the shared Tooltip, reachable by Tab (#9849).
    for (const key of ["abi", "native"]) {
      const badge = q(`plugin-catalog-${key}-beta`)!;
      expect(badge.hasAttribute("title")).toBe(false);
      expect(badge.tabIndex).toBe(0);
      expect(tooltipOf(badge)).toBeTruthy();
    }
    // The numbers live in the tooltip, in plain words (#9949).
    expect(tooltipOf(q("plugin-catalog-abi-beta"))).toBe(
      "This plugin needs a newer version of termiHub. Update termiHub to install it. " +
        "It needs plugin interface 2.0; this termiHub has 1.1."
    );
    expect(tooltipOf(q("plugin-catalog-native-beta"))).toContain("Enable native plugins");
    expect((q("plugin-catalog-install-beta") as HTMLButtonElement).disabled).toBe(true);
    // The line beside the button gives the one next step, without "ABI" (#9949).
    expect(q("plugin-catalog-blocked-beta")!.textContent).toBe(
      "Update termiHub to install it. Check for updates"
    );
    // The button is described by the next step only, not the link's words.
    const describedBy = q("plugin-catalog-install-beta")!.getAttribute("aria-describedby")!;
    expect(document.getElementById(describedBy)!.textContent).toBe(
      "Update termiHub to install it."
    );
    // One click from the card to the update check, in the shared inline link
    // look of every other next-step line (#9975).
    const link = q("plugin-catalog-check-updates-beta")!;
    expect(link.classList.contains("ui-field-link")).toBe(true);
    checkForUpdatesAndOpenMock.mockClear();
    act(() => link.click());
    expect(checkForUpdatesAndOpenMock).toHaveBeenCalledTimes(1);
    // A cause updating termiHub cannot fix has no such link.
    expect(q("plugin-catalog-check-updates-alpha")).toBeNull();

    type("plugin-catalog-search", "beta things");
    expect(q("plugin-catalog-entry-alpha")).toBeNull();
    expect(q("plugin-catalog-entry-beta")).not.toBeNull();
    type("plugin-catalog-search", "zzz");
    expect(q("plugin-catalog-empty")!.textContent).toContain("No plugins match");
  });

  it("flags a plugin not built for this computer or with an unknown build (#9849)", async () => {
    fetchIndexMock.mockResolvedValue(
      result([
        view("gamma", { platformSupported: false, installable: false }),
        view("delta", { toolchain: "undeclared" }, { native: true }),
      ])
    );
    render();
    await click("plugin-catalog-load");
    const platform = q("plugin-catalog-platform-gamma")!;
    expect(platform.textContent).toBe("Not for this computer");
    expect(platform.dataset.tone).toBe("blocked");
    expect(tooltipOf(platform)).toContain("no package for this computer");
    expect(q("plugin-catalog-abi-gamma")).toBeNull();
    const toolchain = q("plugin-catalog-toolchain-delta")!;
    expect(toolchain.textContent).toBe("Build not checked yet");
    expect(toolchain.dataset.tone).toBe("warn");
    expect(toolchain.classList.contains("ui-badge--warning")).toBe(true);
    expect(tooltipOf(toolchain)).toContain("checks it when the plugin loads");
  });

  it("flags a build for another termiHub when the plugin interface fits (#9949)", async () => {
    const reason = "Built for another termiHub build, so this termiHub would refuse to load it.";
    fetchIndexMock.mockResolvedValue(
      result([
        view(
          "eps",
          { toolchain: "mismatch", installable: false, blockedReason: reason },
          { native: true }
        ),
      ])
    );
    render();
    await click("plugin-catalog-load");
    const toolchain = q("plugin-catalog-toolchain-eps")!;
    expect(toolchain.textContent).toBe("Built for another termiHub");
    expect(toolchain.dataset.tone).toBe("blocked");
    expect(q("plugin-catalog-abi-eps")).toBeNull();
    expect(q("plugin-catalog-blocked-eps")!.textContent).toBe(reason);
    // Toolchain mismatch is not fixed by updating: no update link (#9975).
    expect(q("plugin-catalog-check-updates-eps")).toBeNull();
  });

  it("shows an empty index and a load error clearly", async () => {
    fetchIndexMock.mockResolvedValueOnce(result([]));
    render();
    await click("plugin-catalog-load");
    expect(q("plugin-catalog-empty")!.textContent).toContain("No plugins in this index yet");

    fetchIndexMock.mockRejectedValueOnce("could not fetch the plugin index: HTTP 404");
    await click("plugin-catalog-load");
    expect(q("plugin-catalog-error")!.textContent).toContain("HTTP 404");
  });

  describe("the Browse… button's own feedback (#9995)", () => {
    it("does not flash success when the index fails to load", async () => {
      fetchIndexMock.mockRejectedValueOnce({ kind: "unreachable", message: "no route to host" });
      render();
      await click("plugin-catalog-load");
      expect(q("plugin-catalog-error")).not.toBeNull();
      const button = q("plugin-catalog-load")!;
      expect(button.classList.contains("ui-btn--success")).toBe(false);
      expect(button.classList.contains("ui-btn--pending")).toBe(false);
      // The callout is the report; the button adds no generic failure toast.
      expect(toastMock.error).not.toHaveBeenCalled();
    });

    it("does not flash success when Refresh fails after a good load", async () => {
      fetchIndexMock.mockResolvedValueOnce(result([]));
      render();
      await click("plugin-catalog-load");
      act(() => vi.runOnlyPendingTimers());
      fetchIndexMock.mockRejectedValueOnce({ kind: "unreachable", message: "no route to host" });
      await click("plugin-catalog-load");
      expect(q("plugin-catalog-error")).not.toBeNull();
      expect(q("plugin-catalog-load")!.classList.contains("ui-btn--success")).toBe(false);
      expect(toastMock.error).not.toHaveBeenCalled();
    });

    it("still flashes success when the index loads", async () => {
      fetchIndexMock.mockResolvedValueOnce(result([]));
      render();
      await click("plugin-catalog-load");
      expect(q("plugin-catalog-load")!.classList.contains("ui-btn--success")).toBe(true);
    });
  });

  describe("a failed index load (#9847)", () => {
    function errorBox(): HTMLElement {
      return q("plugin-catalog-error")!;
    }

    it("titles the failure, capitalises the reason and offers Retry", async () => {
      fetchIndexMock.mockRejectedValueOnce({
        kind: "unreachable",
        message: "error sending request for url (https://e.com/index.json)",
      });
      render();
      await click("plugin-catalog-load");
      const box = errorBox();
      expect(box.getAttribute("role")).toBe("alert");
      expect(box.dataset.kind).toBe("unreachable");
      expect(box.querySelector(".ui-callout__title")!.textContent).toBe(
        "Couldn't load the plugin index"
      );
      expect(q("plugin-catalog-error-reason")!.textContent).toBe(
        "Error sending request for url (https://e.com/index.json)"
      );

      fetchIndexMock.mockResolvedValueOnce(result([view("alpha")]));
      await click("plugin-catalog-error-retry");
      expect(fetchIndexMock).toHaveBeenCalledTimes(2);
      expect(q("plugin-catalog-error")).toBeNull();
      expect(q("plugin-catalog-entry-alpha")).not.toBeNull();
    });

    it("points at From file / From URL when the default index is unreachable", async () => {
      fetchIndexMock.mockRejectedValueOnce({ kind: "unreachable", message: "HTTP 404" });
      render();
      await click("plugin-catalog-load");
      expect(q("plugin-catalog-error-step")!.textContent).toBe(
        "You can still install a plugin From file… or From URL…."
      );
      expect(q("plugin-catalog-error-use-default")).toBeNull();
    });

    it.each(["signatureMissing", "signatureInvalid"])(
      "says a %s refusal could not be verified and installed nothing",
      async (kind) => {
        fetchIndexMock.mockRejectedValueOnce({
          kind,
          message: "the plugin index signature does not verify",
        });
        render();
        await click("plugin-catalog-load");
        expect(errorBox().dataset.kind).toBe(kind);
        expect(q("plugin-catalog-error-step")!.textContent).toBe(
          "The index was refused because it could not be verified. Nothing was installed."
        );
        expect(q("plugin-catalog-error-reason")!.textContent).toBe(
          "The plugin index signature does not verify"
        );
        expect(q("plugin-catalog-error-retry")).not.toBeNull();
      }
    );

    it("names a custom index and offers to switch back to the default", async () => {
      mockSettings = {
        ...mockSettings,
        pluginIndexUrl: "https://plugins.example.org/index.json",
      } as AppSettings;
      fetchIndexMock.mockRejectedValueOnce({ kind: "unreachable", message: "dns error" });
      render();
      await click("plugin-catalog-load");
      expect(q("plugin-catalog-error-step")!.textContent).toBe(
        "Using a custom index: plugins.example.org"
      );

      fetchIndexMock.mockResolvedValueOnce(result([view("alpha")]));
      await click("plugin-catalog-error-use-default");
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ pluginIndexUrl: undefined })
      );
      // Switching back loads the default index straight away.
      expect(fetchIndexMock).toHaveBeenCalledTimes(2);
      expect(q("plugin-catalog-entry-alpha")).not.toBeNull();
    });

    it("words an untyped rejection the same way", async () => {
      fetchIndexMock.mockRejectedValueOnce("something broke");
      render();
      await click("plugin-catalog-load");
      expect(errorBox().dataset.kind).toBe("other");
      expect(q("plugin-catalog-error-reason")!.textContent).toBe("Something broke");
      expect(q("plugin-catalog-error-retry")).not.toBeNull();
    });
  });

  it("shows whether the loaded index signature was verified (#3716)", async () => {
    const cases: Array<[PluginIndexResult["signature"], string]> = [
      ["verified", "Signature verified"],
      ["unsigned", "Unsigned index"],
      ["notConfigured", "Signature not checked"],
    ];
    render();
    for (const [signature, text] of cases) {
      fetchIndexMock.mockResolvedValueOnce({ ...result([view("alpha")]), signature });
      await click("plugin-catalog-load");
      const notice = q("plugin-catalog-signature")!;
      expect(notice.dataset.status).toBe(signature);
      expect(notice.textContent).toContain(text);
    }
    // The unsigned notice is announced; the others are quiet.
    expect(q("plugin-catalog-signature")!.getAttribute("role")).toBeNull();
    fetchIndexMock.mockResolvedValueOnce({ ...result([]), signature: "unsigned" });
    await click("plugin-catalog-load");
    expect(q("plugin-catalog-signature")!.getAttribute("role")).toBe("status");
  });

  it("shows no signature notice while nothing is loaded or loading failed", async () => {
    render();
    expect(q("plugin-catalog-signature")).toBeNull();
    fetchIndexMock.mockRejectedValueOnce(
      "the plugin index signature does not verify against the termiHub plugin-index key"
    );
    await click("plugin-catalog-load");
    expect(q("plugin-catalog-signature")).toBeNull();
    expect(q("plugin-catalog-error")!.textContent).toContain("does not verify");
  });

  it("shows update and installed states against the live plugin list", async () => {
    mockPlugins = [
      { manifest: { id: "alpha", version: "1.0.0" } } as InstalledPlugin,
      { manifest: { id: "gamma", version: "1.2.0" } } as InstalledPlugin,
    ];
    fetchIndexMock.mockResolvedValue(
      result([
        view("alpha", { installStatus: "updateAvailable", installedVersion: "1.0.0" }),
        view("gamma", {
          installStatus: "installed",
          installedVersion: "1.2.0",
          installable: false,
          blockedReason: "This version is installed.",
        }),
      ])
    );
    render();
    await click("plugin-catalog-load");
    expect(q("plugin-catalog-status-alpha")!.textContent).toContain("v1.0.0 → v1.2.0");
    expect(q("plugin-catalog-install-alpha")!.textContent).toContain("Update");
    expect(q("plugin-catalog-status-gamma")!.textContent).toBe("Installed");
    expect((q("plugin-catalog-install-gamma") as HTMLButtonElement).disabled).toBe(true);
    expect(q("plugin-catalog-blocked-gamma")).toBeNull();
  });

  it("shares a loaded index's update offers with the Plugins view (#3717)", async () => {
    usePluginUpdateStore.setState({ indexOffers: {}, indexError: null });
    fetchIndexMock.mockResolvedValue(
      result([
        view("alpha", { installStatus: "updateAvailable", installedVersion: "1.0.0" }),
        view("beta"),
      ])
    );
    render();
    await click("plugin-catalog-load");
    expect(Object.keys(usePluginUpdateStore.getState().indexOffers)).toEqual(["alpha"]);
  });

  it("downloads a listed plugin and opens the normal install dialog", async () => {
    fetchIndexMock.mockResolvedValue(result([view("alpha")]));
    downloadIndexMock.mockResolvedValue("/cache/plugin-downloads/alpha-1.2.0.termihub-plugin");
    render();
    await click("plugin-catalog-load");
    await click("plugin-catalog-install-alpha");

    expect(downloadIndexMock).toHaveBeenCalledWith("alpha");
    expect(previewMock).toHaveBeenCalledWith("/cache/plugin-downloads/alpha-1.2.0.termihub-plugin");
    expect(assessTrustMock).toHaveBeenCalled();
    expect(q("install-dialog")!.textContent).toBe(
      "/cache/plugin-downloads/alpha-1.2.0.termihub-plugin|alpha"
    );
  });

  it("reports a failed (e.g. checksum-mismatch) download without opening the dialog", async () => {
    fetchIndexMock.mockResolvedValue(result([view("alpha")]));
    downloadIndexMock.mockRejectedValue("does not match the expected SHA-256");
    render();
    await click("plugin-catalog-load");
    await click("plugin-catalog-install-alpha");
    expect(toastMock.error).toHaveBeenCalledWith(
      expect.stringContaining("SHA-256"),
      expect.anything()
    );
    expect(q("install-dialog")).toBeNull();
  });

  it("persists a custom https index URL and refuses plain http", async () => {
    render();
    await click("plugin-catalog-url-disclosure");
    type("plugin-catalog-url", "http://evil.example/index.json");
    act(() =>
      q("plugin-catalog-url")!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
    );
    expect(updateSettings).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Only https:// URLs are allowed.");
    expect((q("plugin-catalog-load") as HTMLButtonElement).disabled).toBe(true);

    type("plugin-catalog-url", "https://corp.example/index.json");
    act(() =>
      q("plugin-catalog-url")!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }))
    );
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ pluginIndexUrl: "https://corp.example/index.json" })
    );
  });

  it("offers to reset a custom index URL to the default", async () => {
    mockSettings = { ...mockSettings, pluginIndexUrl: "https://corp.example/index.json" };
    render();
    await click("plugin-catalog-url-reset");
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ pluginIndexUrl: undefined })
    );
  });

  it("installs from a pasted URL only with an https URL and a valid checksum", async () => {
    downloadUrlMock.mockResolvedValue("/cache/plugin-downloads/url-x.termihub-plugin");
    render();
    await click("plugin-url-install-toggle");
    const button = () => q("plugin-url-install-download") as HTMLButtonElement;
    // Off with its reason, reachable by Tab (#9849).
    expect(button().getAttribute("aria-disabled")).toBe("true");
    expect(tooltipOf(button())).toBe("Enter the package URL and its SHA-256 checksum.");
    type("plugin-url-install-url", "https://e.com/p.termihub-plugin");
    type("plugin-url-install-sha", "nope");
    expect(button().getAttribute("aria-disabled")).toBe("true");
    type("plugin-url-install-sha", SHA);
    expect(button().disabled).toBe(false);
    await click("plugin-url-install-download");
    expect(downloadUrlMock).toHaveBeenCalledWith("https://e.com/p.termihub-plugin", SHA);
    expect(q("install-dialog")!.textContent).toContain("url-x.termihub-plugin");
  });
});

describe("catalog helpers", () => {
  it("matches search on name, id, author and description", () => {
    const v = view("alpha");
    expect(entryMatches(v, "")).toBe(true);
    expect(entryMatches(v, "PLUGIN ALPHA")).toBe(true);
    expect(entryMatches(v, "jane")).toBe(true);
    expect(entryMatches(v, "alpha things")).toBe(true);
    expect(entryMatches(v, "nothing")).toBe(false);
  });

  it("matches search diacritic-insensitively (#4582)", () => {
    const v = view("beta", {}, { author: "Jürgen Müller" });
    expect(entryMatches(v, "muller")).toBe(true);
    expect(entryMatches(v, "  JURGEN ")).toBe(true);
    expect(entryMatches(v, "meier")).toBe(false);
  });

  it("validates URL and checksum fields", () => {
    expect(urlFieldError("")).toBeNull();
    expect(urlFieldError("https://e.com/x")).toBeNull();
    expect(urlFieldError("http://e.com/x")).not.toBeNull();
    expect(urlFieldError("file:///etc/passwd")).not.toBeNull();
    expect(shaFieldError("")).toBeNull();
    expect(shaFieldError(SHA.toUpperCase())).toBeNull();
    expect(shaFieldError("abc")).not.toBeNull();
  });
});

describe("plugin catalog blocked badge tone (#8239)", () => {
  /** The colour declaration of the rule for exactly `selector` in `css`. */
  function colourOf(css: string, selector: string): string | undefined {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rule = new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, "m").exec(css);
    return /(?:^|;|\s)color:\s*([^;]+);/.exec(rule?.[1] ?? "")?.[1].trim();
  }

  it("paints a blocked badge in the sidebar Blocked mark's tone", () => {
    const read = (rel: string) =>
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), rel), "utf8");
    // A blocked badge is the shared warning badge (#9674); its glyph takes the tone.
    const catalog = colourOf(read("../ui/ui.css"), ".ui-badge--warning .ui-badge__icon");
    const sidebar = colourOf(
      read("../Sidebar/ConnectionList.css"),
      `.tree-row-mark--${BLOCKED_TONE}`
    );
    expect(catalog).toBe("var(--color-warning)");
    expect(catalog).toBe(sidebar);
  });
});
