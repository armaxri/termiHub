import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { SettingsPanel } from "./SettingsPanel";
import { clearOverrides, unbindAction } from "@/services/keybindings";
import { UNSET_SHORTCUT_TEXT } from "@/components/KeyboardShortcuts/unsetShortcutText";

/**
 * Search-mode rendering (#3308): a query that matches a category's registry
 * entries must mount that category's section, including sections that used to
 * live outside the searchable index (Updates, External Files).
 */

vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

// The Editor page's lazy Monaco/Shiki chunk is not under test here (#6548).
vi.mock("./EditorSettingsSection", () => ({ EditorSettingsSection: () => null }));

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <SettingsPanel tabId="settings-search-tab" isVisible={true} />
      </TooltipProvider>
    );
  });
}

function search(query: string) {
  const input = container.querySelector<HTMLInputElement>(".settings-search input");
  if (!input) throw new Error("search input not found");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/**
 * Search, then let the mounted sections' async loads settle inside act(). A
 * query that matches General mounts its log-path and shell lookups, whose
 * late state updates would otherwise each log an act() warning.
 */
async function searchSettled(query: string) {
  search(query);
  await act(async () => {
    await Promise.resolve();
  });
}

function navItem(id: string): HTMLElement | null {
  return container.querySelector(`[data-testid='settings-nav-${id}']`);
}

setupSettingsRegion();

describe("SettingsPanel — search surfaces every settings section (#3308)", () => {
  beforeEach(() => {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    useAppStore.setState(useAppStore.getInitialState());

    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "get_app_info") return Promise.resolve({ version: "0.0.0", gitHash: "abc" });
      // The Security trust lists (#5365 tests open that category).
      if (cmd === "rdp_trust_list" || cmd === "ssh_trust_list") return Promise.resolve([]);
      // The Plugins lists: "advanced" finds Plugins, folded under Advanced until #5860.
      if (cmd.startsWith("list_")) return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers an Updates category in the nav", async () => {
    await render();
    expect(navItem("updates")).not.toBeNull();
  });

  it("shows the update auto-check preference when searching 'auto-check'", async () => {
    await render();
    search("auto-check");
    expect(container.querySelector("[data-testid='update-settings']")).not.toBeNull();
    expect(container.querySelector("[data-testid='update-auto-check']")).not.toBeNull();
    // Only the matched field is shown; the status block stays hidden.
    expect(container.querySelector("[data-testid='update-check-now']")).toBeNull();
    expect(navItem("updates")?.className).not.toContain("settings-nav__item--dimmed");
  });

  it("shows the update status block when searching 'check now'", async () => {
    await render();
    search("check now");
    expect(container.querySelector("[data-testid='update-check-now']")).not.toBeNull();
  });

  it("shows the external connection files section when searching 'external'", async () => {
    await render();
    search("external");
    expect(container.querySelector("[data-testid='external-files-add']")).not.toBeNull();
    expect(navItem("external-files")?.className).not.toContain("settings-nav__item--dimmed");
  });

  it("offers a Monitoring category with the host-monitoring settings (#5775)", async () => {
    await render();
    expect(navItem("monitoring")).not.toBeNull();
    act(() => navItem("monitoring")!.click());
    const page = container.querySelector("[data-testid='settings-monitoring']");
    expect(page).not.toBeNull();
    for (const id of [
      "toggle-power-monitoring",
      "toggle-monitor-local-shells",
      "settings-status-bar-metrics",
    ]) {
      expect(page!.querySelector(`[data-testid='${id}']`)).not.toBeNull();
    }
    act(() => navItem("external-files")!.click());
    expect(container.querySelector("[data-testid='toggle-power-monitoring']")).toBeNull();
  });

  it("shows the File browser toggle under Connection defaults, not External files (#5786, #5860)", async () => {
    await render();
    act(() => navItem("external-files")!.click());
    expect(container.querySelector("[data-testid='external-files-add']")).not.toBeNull();
    expect(container.querySelector("[data-testid='toggle-file-browser']")).toBeNull();
    await act(async () => navItem("general")!.click());
    expect(container.querySelector("[data-testid='toggle-file-browser']")).toBeNull();
    expect(container.querySelector("[data-testid='settings-default-user']")).toBeNull();
    await act(async () => navItem("connection-defaults")!.click());
    expect(container.querySelector("[data-testid='settings-default-user']")).not.toBeNull();
    const toggle = container.querySelector("[data-testid='toggle-file-browser']");
    expect(toggle).not.toBeNull();
    expect(
      container.querySelector("[data-testid='settings-default-x11-forwarding']")
    ).not.toBeNull();
  });

  it("shows Open saved file in tab on the Editor page (#6548)", async () => {
    await render();
    const toggle = "[data-testid='settings-ask-open-saved-file-in-tab']";
    await act(async () => navItem("editor")!.click());
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector("[data-testid='settings-editor-opening']")).not.toBeNull();
    expect(container.querySelector(toggle)).not.toBeNull();
  });

  it("finds Open saved file in tab on the Editor page by search (#6548)", async () => {
    await render();
    await searchSettled("open saved file");
    expect(
      container.querySelector("[data-testid='settings-ask-open-saved-file-in-tab']")
    ).not.toBeNull();
    expect(navItem("editor")?.className).not.toContain("settings-nav__item--dimmed");
    expect(
      container.querySelector("[data-testid='settings-result-path-editor']")?.textContent
    ).toContain("Terminal ▸ Editor");
  });

  it("finds the File browser toggle by its old and new search words (#5786)", async () => {
    await render();
    for (const query of [
      "file browser",
      "sftp",
      "advanced",
      "external",
      "new connection",
      "general",
      "connection defaults",
    ]) {
      await searchSettled(query);
      expect(container.querySelector("[data-testid='toggle-file-browser']"), query).not.toBeNull();
      expect(navItem("connection-defaults")?.className, query).not.toContain(
        "settings-nav__item--dimmed"
      );
    }
  });

  it.each(["monitoring", "advanced", "external"])(
    "finds the monitoring settings by searching '%s' (#5775)",
    async (query) => {
      await render();
      await searchSettled(query);
      expect(container.querySelector("[data-testid='toggle-power-monitoring']")).not.toBeNull();
      expect(container.querySelector("[data-testid='toggle-monitor-local-shells']")).not.toBeNull();
      expect(navItem("monitoring")?.className).not.toContain("settings-nav__item--dimmed");
    }
  );

  it("offers a Schedules category and finds it by searching 'pause' (#4623)", async () => {
    await render();
    expect(navItem("schedules")).not.toBeNull();
    search("schedule");
    expect(container.querySelector("[data-testid='schedules-settings']")).not.toBeNull();
    expect(navItem("schedules")?.className).not.toContain("settings-nav__item--dimmed");
    search("pause");
    expect(container.querySelector("[data-testid='schedules-settings']")).not.toBeNull();
    // Its old home's word (#5860).
    search("advanced");
    expect(container.querySelector("[data-testid='schedules-settings']")).not.toBeNull();
  });

  it("says which page each result is on, and goes there (#5860)", async () => {
    await render();
    await searchSettled("default user");
    const path = container.querySelector(
      "[data-testid='settings-result-path-connection-defaults']"
    );
    expect(path?.textContent).toContain("Connections ▸ Connection defaults");
    const show = container.querySelector<HTMLElement>(
      "[data-testid='settings-result-show-connection-defaults']"
    )!;
    expect(show.textContent).toBe("Show in Connection defaults");
    await act(async () => show.click());
    expect(container.querySelector(".settings-search input")).toHaveProperty("value", "");
    expect(navItem("connection-defaults")?.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector("[data-testid^='settings-result-path-']")).toBeNull();
  });

  it("opens Plugins with the installed plugins, then browsing, then the gates", async () => {
    await render();
    await act(async () => navItem("plugins")!.click());
    // The page's own hidden h2 (#6598) names the category, not a section.
    const headings = Array.from(
      container.querySelectorAll(
        "[data-testid='settings-panel-content'] h3, [data-testid='settings-panel-content'] h2"
      )
    )
      .filter((h) => h.getAttribute("data-testid") !== "settings-page-heading")
      .map((h) => h.textContent?.trim());
    expect(headings.slice(0, 2)).toEqual(["Installed plugins", "Add a plugin"]);
  });

  it("finds each way to add a plugin and opens the folded one it matched (#6678)", async () => {
    await render();
    const q = (id: string) => container.querySelector(`[data-testid='${id}']`);
    await searchSettled("from file");
    expect(q("plugin-settings-install-from-file")).not.toBeNull();
    await searchSettled("sha-256");
    expect(q("plugin-url-install")).not.toBeNull();
    await searchSettled("different index");
    expect(q("plugin-catalog-url")).not.toBeNull();
  });

  it("ends a search when a page is chosen in the nav (#5860)", async () => {
    await render();
    await searchSettled("vault");
    await act(async () => navItem("backup")!.click());
    expect(container.querySelector(".settings-search input")).toHaveProperty("value", "");
    expect(container.querySelector("[data-testid='backup-restore-settings']")).not.toBeNull();
    expect(container.querySelector("[data-testid='password-backup']")).toBeNull();
  });

  it("lands every old deep link on a page that exists (#5860)", async () => {
    await render();
    for (const category of [
      "general",
      "keyboard",
      "plugins",
      "import",
      "backup",
      "security",
      "trusted-hosts",
      "schedules",
      "local-programs",
      "monitoring",
      "x-server",
      "portable",
      "external-files",
      "shell-integration",
    ]) {
      await act(async () => {
        useAppStore.setState({ pendingSettingsCategory: category });
      });
      expect(navItem(category)?.getAttribute("aria-selected"), category).toBe("true");
    }
  });

  it("still reports no results for a query nothing matches", async () => {
    await render();
    search("zzz-no-such-setting");
    expect(container.querySelector(".settings-panel__no-results")).not.toBeNull();
  });

  describe("multi-word queries, shortcut results and next steps (#7139)", () => {
    const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid='${id}']`);
    const keyboardSearch = () =>
      container.querySelector<HTMLInputElement>("[data-testid='keyboard-settings-search']");

    it("finds a setting by words in any order ('rebind shortcuts', 'shortcuts rebind')", async () => {
      await render();
      for (const query of ["rebind shortcuts", "shortcuts rebind"]) {
        await searchSettled(query);
        expect(byTestId("settings-result-path-keyboard"), query).not.toBeNull();
        expect(byTestId("settings-no-results"), query).toBeNull();
      }
    });

    it("lists a shortcut action and opens Keyboard with focus on its row (#8913)", async () => {
      await render();
      await searchSettled("toggle sidebar");
      const result = byTestId("settings-shortcut-result-toggle-sidebar");
      expect(result).not.toBeNull();
      expect(result?.textContent).toContain("Toggle sidebar");
      // The nav marks Keyboard although no setting there matched.
      expect(navItem("keyboard")?.className).not.toContain("settings-nav__item--dimmed");

      act(() => result?.click());
      expect(navItem("keyboard")?.getAttribute("aria-selected")).toBe("true");
      expect(container.querySelector<HTMLInputElement>(".settings-search input")?.value).toBe("");
      // The whole table shows, and the action's own row takes focus.
      expect(keyboardSearch()?.value).toBe("");
      expect(byTestId("keybinding-row-new-terminal")).not.toBeNull();
      expect(document.activeElement).toBe(byTestId("keybinding-binding-toggle-sidebar"));
    });

    it("says 'Not set' for an action without a shortcut, as the Keyboard page does (#8913)", async () => {
      unbindAction("toggle-sidebar");
      try {
        await render();
        await searchSettled("toggle sidebar");
        const result = byTestId("settings-shortcut-result-toggle-sidebar");
        expect(result?.textContent).toContain(UNSET_SHORTCUT_TEXT);
        expect(result?.textContent).not.toContain("Not bound");
      } finally {
        clearOverrides();
      }
    });

    it("keeps the Keyboard search empty when the page is opened again from the nav", async () => {
      await render();
      await searchSettled("toggle sidebar");
      act(() => byTestId("settings-shortcut-result-toggle-sidebar")?.click());
      act(() => navItem("updates")?.click());
      act(() => navItem("keyboard")?.click());
      expect(keyboardSearch()?.value).toBe("");
    });

    it("offers clear, the shortcuts and the palette when nothing matches", async () => {
      await render();
      search("zzz-no-such-setting");
      expect(byTestId("settings-no-results")?.textContent).toContain("zzz-no-such-setting");

      // The palette opens with the search typed in, not empty (#9223).
      act(() => byTestId("settings-no-results-palette")?.click());
      expect(useAppStore.getState().commandPaletteOpen).toBe(true);
      expect(useAppStore.getState().pendingPaletteQuery).toBe("zzz-no-such-setting");

      // Browse carries the search along (#9143).
      act(() => byTestId("settings-no-results-shortcuts")?.click());
      expect(navItem("keyboard")?.getAttribute("aria-selected")).toBe("true");
      expect(keyboardSearch()?.value).toBe("zzz-no-such-setting");

      search("zzz-no-such-setting");
      act(() => byTestId("settings-no-results-clear")?.click());
      expect(container.querySelector<HTMLInputElement>(".settings-search input")?.value).toBe("");
      expect(byTestId("settings-no-results")).toBeNull();
    });
  });

  describe("RDP certificates follow the experimental gate (#5365)", () => {
    const rdpSection = () => container.querySelector("[data-testid='settings-rdp-trust']");
    const sshSection = () => container.querySelector("[data-testid='settings-ssh-trust']");

    function openSecurity() {
      act(() => navItem("trusted-hosts")?.click());
    }

    it("hides the section and its search entry while experimental features are off", async () => {
      seedSettings({ experimentalFeaturesEnabled: false });
      await render();
      openSecurity();
      expect(rdpSection()).toBeNull();
      expect(sshSection()).not.toBeNull();

      // "rdp" finds the switch that turns RDP on (its hint names it, #5858),
      // never the hidden certificate list.
      search("rdp");
      expect(rdpSection()).toBeNull();
      expect(
        container.querySelector("[data-testid='settings-experimental-features']")
      ).not.toBeNull();

      search("certificate");
      expect(rdpSection()).toBeNull();
    });

    it("shows the section and finds it by search while experimental features are on", async () => {
      seedSettings({ experimentalFeaturesEnabled: true });
      await render();
      openSecurity();
      expect(rdpSection()).not.toBeNull();

      search("remote desktop");
      expect(rdpSection()).not.toBeNull();
      expect(navItem("trusted-hosts")?.className).not.toContain("settings-nav__item--dimmed");
    });
  });

  describe("Security split by task (#6677)", () => {
    const has = (testId: string) => container.querySelector(`[data-testid='${testId}']`) !== null;

    it("shows passwords on Passwords, trust lists on Trusted hosts, programs on Local programs", async () => {
      seedSettings({ experimentalFeaturesEnabled: true });
      await render();

      await act(async () => navItem("security")!.click());
      expect(has("security-credential-storage-title")).toBe(true);
      expect(has("settings-ssh-trust")).toBe(false);
      expect(has("workflow-local-process-toggle")).toBe(false);

      await act(async () => navItem("trusted-hosts")!.click());
      expect(has("settings-ssh-trust")).toBe(true);
      expect(has("settings-rdp-trust")).toBe(true);
      expect(has("security-credential-storage-title")).toBe(false);
      expect(has("workflow-local-process-toggle")).toBe(false);

      await act(async () => navItem("local-programs")!.click());
      expect(has("workflow-local-process-toggle")).toBe(true);
      expect(has("settings-ssh-trust")).toBe(false);
      expect(has("security-credential-storage-title")).toBe(false);
    });

    it("finds the host keys and the local-programs switch in their new place", async () => {
      await render();

      await searchSettled("host key");
      expect(has("settings-result-path-trusted-hosts")).toBe(true);
      expect(
        container.querySelector("[data-testid='settings-result-path-trusted-hosts']")?.textContent
      ).toContain("Security and data ▸ Trusted hosts");
      expect(has("settings-ssh-trust")).toBe(true);

      await searchSettled("local programs");
      expect(
        container.querySelector("[data-testid='settings-result-path-local-programs']")?.textContent
      ).toContain("Automation ▸ Local programs");
      expect(has("workflow-local-process-toggle")).toBe(true);
    });
  });
  describe("best match first, matching rows only (#8404)", () => {
    const resultPages = () =>
      [...container.querySelectorAll("[data-testid^='settings-result-path-']")].map((el) =>
        el.getAttribute("data-testid")?.replace("settings-result-path-", "")
      );
    const has = (id: string) => container.querySelector(`[data-testid='${id}']`) !== null;

    it("opens 'advanced' on X server, not on Plugins", async () => {
      await render();
      await searchSettled("advanced");
      const pages = resultPages();
      expect(pages[0]).toBe("x-server");
      expect(pages.indexOf("x-server")).toBeLessThan(pages.indexOf("plugins"));
    });

    it("opens 'reset' on Reset all settings, before the shortcut table", async () => {
      await render();
      await searchSettled("reset");
      const pages = resultPages();
      expect(pages[0]).toBe("backup");
      expect(pages.indexOf("backup")).toBeLessThan(pages.indexOf("keyboard"));
      expect(has("backup-export-btn")).toBe(false);
    });

    it("shows the host-key rows, not the whole Backup page, for 'host key'", async () => {
      await render();
      await searchSettled("host key");
      expect(resultPages()[0]).toBe("trusted-hosts");
      expect(has("backup-export-btn")).toBe(false);
      expect(has("backup-restore-settings")).toBe(false);
    });

    it("finds About termiHub by 'about' and opens it", async () => {
      await render();
      await searchSettled("about");
      expect(resultPages()[0]).toBe("updates");
      const open = container.querySelector<HTMLButtonElement>(
        "[data-testid='settings-open-about']"
      );
      expect(open).not.toBeNull();
      act(() => open!.click());
      expect(useAppStore.getState().overlayView).toBe("about");
    });

    it("opens 'update' on Updates, with only the plugin update row (#8451)", async () => {
      await render();
      await searchSettled("update");
      const pages = resultPages();
      expect(pages[0]).toBe("updates");
      expect(pages).not.toContain("shell-integration");
      expect(has("settings-plugin-catalog")).toBe(false);
      expect(has("settings-trusted-publishers")).toBe(false);
      expect(has("backup-export-btn")).toBe(false);
      expect(has("stored-data-skipped-update")).toBe(true);
      expect(has("stored-data-session-history")).toBe(false);
    });

    it("shows only password rows for 'password' (#8451)", async () => {
      await render();
      await searchSettled("password");
      expect(resultPages()[0]).toBe("security");
      expect(has("stored-data-passwords")).toBe(true);
      expect(has("stored-data-location")).toBe(false);
      expect(has("stored-data-session-history")).toBe(false);
      expect(has("stored-data-network-history")).toBe(false);
      expect(has("stored-data-skipped-update")).toBe(false);
      expect(has("stored-data-reset-settings")).toBe(false);
      expect(has("backup-export-btn")).toBe(false);
    });

    it("leaves the Reset block out of 'clear' (#8451)", async () => {
      await render();
      await searchSettled("clear");
      expect(resultPages()[0]).toBe("backup");
      expect(has("stored-data-session-history")).toBe(true);
      expect(has("stored-data-reset-settings")).toBe(false);
      expect(has("stored-data-location")).toBe(false);
    });

    it("links to the shortcut table for 'reset' instead of showing it (#8451)", async () => {
      await render();
      await searchSettled("reset");
      expect(has("settings-keyboard-shortcuts-link")).toBe(true);
      expect(has("keyboard-settings-search")).toBe(false);
      expect(container.querySelector("[data-testid^='keybinding-row-']")).toBeNull();
      act(() =>
        container
          .querySelector<HTMLButtonElement>("[data-testid='settings-open-keyboard-shortcuts']")!
          .click()
      );
      expect(navItem("keyboard")?.getAttribute("aria-selected")).toBe("true");
      expect(has("keyboard-settings-search")).toBe(true);
    });

    it("shows the whole shortcut table for 'shortcut' (#8451)", async () => {
      await render();
      await searchSettled("shortcut");
      expect(resultPages()[0]).toBe("keyboard");
      expect(has("keyboard-settings-search")).toBe(true);
      expect(has("settings-keyboard-shortcuts-link")).toBe(false);
    });

    it("still shows the whole Backup page in the category view", async () => {
      await render();
      await act(async () => navItem("backup")!.click());
      expect(has("backup-export-btn")).toBe(true);
    });
  });
});
