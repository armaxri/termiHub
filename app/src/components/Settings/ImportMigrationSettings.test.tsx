import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { readTextFile } from "@tauri-apps/plugin-fs";
import {
  discoverMobaxtermConfigs,
  discoverPuttySessions,
  importInventoryHosts,
  importSshConfigConnections,
} from "@/services/api";
import { open as openFileDialog } from "@/services/nativeDialog";
import { toast } from "@/components/ui";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { FLEET_NEEDS_TEMPLATE_HINT, ImportMigrationSettings } from "./ImportMigrationSettings";
import type { SavedConnection } from "@/types/connection";
import { INVENTORY_FORMAT_HINT } from "./importFileMessages";
import { frontendError } from "@/utils/frontendLog";
import { inRowActionsSlot } from "@/test/settingsRowActions";
import { withTooltip } from "@/test/tooltip";
import {
  IMPORT_AUTOMATIONS_ANCHOR,
  IMPORT_WORKSPACES_ANCHOR,
  IMPORT_BETWEEN_INSTALLS_ANCHOR,
  IMPORT_FROM_TOOL_ANCHOR,
} from "./settingsAnchors";

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  discoverMobaxtermConfigs: vi.fn(),
  discoverPuttySessions: vi.fn(() => Promise.resolve(0)),
  importInventoryHosts: vi.fn(),
  importSshConfigConnections: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/services/nativeDialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ readTextFile: vi.fn() }));
vi.mock("@/utils/frontendLog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/frontendLog")>()),
  frontendError: vi.fn(),
}));

// The saved connections; onboarding needs a host-based one to copy (#7198).
const sshTemplate = {
  id: "tpl",
  name: "tpl",
  folderId: null,
  config: { type: "ssh", config: { host: "box", username: "admin" } },
} as unknown as SavedConnection;
let mockConnections: SavedConnection[] = [sshTemplate];
vi.mock("@/store/useProjectedConnections", () => ({
  useProjectedConnections: () => ({ connections: mockConnections, folders: [] }),
}));

const mockedDiscover = vi.mocked(discoverMobaxtermConfigs);
const mockedPutty = vi.mocked(discoverPuttySessions);
const mockedOpen = vi.mocked(openFileDialog);
const mockedRead = vi.mocked(readTextFile);
const mockedInventory = vi.mocked(importInventoryHosts);
const mockedSshConfig = vi.mocked(importSshConfigConnections);

/** The section test ids inside a group, in document order. */
function sectionsIn(groupTestid: string): string[] {
  return Array.from(
    container.querySelectorAll(`[data-testid="${groupTestid}"] > section[data-testid]`)
  ).map((el) => el.getAttribute("data-testid") ?? "");
}

/** Stand-in for one `~/.ssh/config` host; only the count matters here. */
function sshHosts(n: number) {
  return Array.from({ length: n }, () => ({})) as unknown as Awaited<
    ReturnType<typeof importSshConfigConnections>
  >;
}

let container: HTMLDivElement;
let root: Root;

async function renderSettings() {
  await act(async () => {
    root.render(withTooltip(<ImportMigrationSettings />));
  });
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function q(testid: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testid}"]`);
}

/** Open a row's "?" help (#8704) and return the text it shows. */
function openHelp(testid: string): string {
  act(() => q(testid)!.click());
  return document.querySelector(`[data-testid="${testid}-content"]`)?.textContent ?? "";
}

setupSettingsRegion();

describe("ImportMigrationSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    mockedSshConfig.mockResolvedValue([]);
    mockedPutty.mockResolvedValue(0);
    mockConnections = [sshTemplate];
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("names the discovered MobaXterm configuration", async () => {
    mockedDiscover.mockResolvedValue([
      { path: "C:\\Users\\a\\AppData\\Roaming\\MobaXterm\\MobaXterm.ini", source: "installed" },
    ]);
    await renderSettings();
    expect(q("import-migration-mobaxterm-hint")?.textContent).toContain(
      "Found MobaXterm configuration at C:\\Users\\a\\AppData\\Roaming\\MobaXterm\\MobaXterm.ini"
    );
  });

  it("explains the manual pick when nothing is found or discovery fails", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    expect(q("import-migration-mobaxterm-hint")?.textContent).toContain(
      "No MobaXterm configuration was found"
    );

    act(() => root.unmount());
    root = createRoot(container);
    mockedDiscover.mockRejectedValue("boom");
    await renderSettings();
    expect(q("import-migration-mobaxterm-hint")?.textContent).toContain(
      "No MobaXterm configuration was found"
    );
  });

  function mobaxtermDescription(): string {
    return openHelp("import-migration-mobaxterm-help");
  }

  it("keeps each importer's hint to the found line plus one sentence (#8704)", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    for (const section of ["mobaxterm", "putty", "ssh-config", "inventory"]) {
      const lines = container.querySelectorAll(
        `[data-testid="import-migration-${section}"] .import-migration__line`
      );
      expect(lines, section).toHaveLength(1);
      expect(lines[0].textContent!.length, section).toBeLessThanOrEqual(80);
    }
    expect(q("import-migration-csv-format")).toBeNull();
  });

  it("puts the PuTTY details behind the help tip (#8704)", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    const help = openHelp("import-migration-putty-help");
    expect(help).toContain(".reg file");
    expect(help).toContain("Passwords are never imported.");
  });

  it("does not name RDP or VNC while experimental features are off (#5365)", async () => {
    mockedDiscover.mockResolvedValue([]);
    seedSettings({ experimentalFeaturesEnabled: false });
    await renderSettings();
    const text = mobaxtermDescription();
    expect(text).toContain("Telnet, Serial, FTP, local shell and WSL");
    expect(text).not.toMatch(/RDP|VNC/);
  });

  it("names RDP and VNC while experimental features are on (#5365)", async () => {
    mockedDiscover.mockResolvedValue([]);
    seedSettings({ experimentalFeaturesEnabled: true });
    await renderSettings();
    expect(mobaxtermDescription()).toContain("Telnet, Serial, RDP, VNC, FTP, local shell and WSL");
  });

  it("opens the MobaXterm import dialog through the store", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    expect(useAppStore.getState().mobaxtermImportOpen).toBe(false);
    await act(async () => {
      q("import-migration-mobaxterm-btn")!.click();
    });
    expect(useAppStore.getState().mobaxtermImportOpen).toBe(true);
  });

  it("is the single home for every import: one section per importer", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    for (const id of [
      "import-migration-ssh-config",
      "import-migration-inventory",
      "import-migration-json",
      "import-migration-mobaxterm",
      "import-migration-putty",
      "import-migration-backup",
    ]) {
      expect(q(id), id).not.toBeNull();
    }
  });

  it("opens the ~/.ssh/config bulk importer in place", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    expect(document.querySelector('[data-testid="bulk-ssh-import-dialog"]')).toBeNull();
    await act(async () => {
      q("import-migration-ssh-config-btn")!.click();
    });
    expect(document.querySelector('[data-testid="bulk-ssh-import-dialog"]')).not.toBeNull();
    expect(importSshConfigConnections).toHaveBeenCalled();
  });

  it("onboards hosts from a picked inventory file", async () => {
    mockedDiscover.mockResolvedValue([]);
    mockedOpen.mockResolvedValue("/tmp/hosts.csv");
    mockedInventory.mockResolvedValue([{ host: "10.0.0.1" } as never]);
    await renderSettings();
    await act(async () => {
      q("import-migration-csv-btn")!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockedInventory).toHaveBeenCalledWith("/tmp/hosts.csv");
    expect(document.querySelector('[data-testid="fleet-onboard-dialog"]')).not.toBeNull();
  });

  it("tells the user when the inventory file has no hosts", async () => {
    mockedDiscover.mockResolvedValue([]);
    mockedOpen.mockResolvedValue("/tmp/empty.csv");
    mockedInventory.mockResolvedValue([]);
    const info = vi.spyOn(toast, "info");
    await renderSettings();
    await act(async () => {
      q("import-migration-csv-btn")!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    // The file is named and the accepted format repeated (#6813).
    expect(info).toHaveBeenCalledWith(`No hosts found in empty.csv. ${INVENTORY_FORMAT_HINT}`);
    expect(document.querySelector('[data-testid="fleet-onboard-dialog"]')).toBeNull();
  });

  it("puts every section's buttons in the shared row actions slot (#8064)", async () => {
    mockedDiscover.mockResolvedValue([]);
    mockConnections = [];
    await renderSettings();
    for (const id of [
      "import-migration-mobaxterm-btn",
      "import-migration-putty-btn",
      "import-migration-ssh-config-btn",
      "import-migration-csv-btn",
      "import-migration-csv-new-connection",
      "import-migration-json-import-btn",
      "import-migration-json-export-btn",
      "import-migration-automations-import-btn",
      "import-migration-automations-export-btn",
      "import-migration-backup-link",
    ]) {
      expect(inRowActionsSlot(q(id)), id).toBe(true);
    }
  });

  it("names each section's row after the section and keeps its text as the hint (#8064)", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    const labels = Array.from(
      container.querySelectorAll(".import-migration__group .settings-form__label")
    ).map((el) => el.textContent);
    expect(labels).toEqual([
      "Import from MobaXterm",
      "Import from PuTTY",
      "Import from ~/.ssh/config",
      "Onboard hosts from a CSV / inventory",
      "Import / export connections",
      "Import / export automations",
      "Import / export workspaces",
      "Import / export settings",
      "Import / export keyboard shortcuts",
      "Import / export themes",
      "Back up or move everything",
    ]);
    const row = q("import-migration-json")!.querySelector(".settings-form__field--actions")!;
    expect(row.querySelector(".settings-form__hint")?.textContent).toContain(
      "Move saved connections and folders between termiHub installs"
    );
  });

  it("describes a backup's contents in the words Backup & restore uses (#9433)", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    expect(q("import-migration-backup-hint")?.textContent).toBe(
      "To move all app data to a new machine (connections, settings, plugins, host keys and saved passwords), use Backup & restore."
    );
  });

  describe("onboarding pre-check (#7198)", () => {
    it("is unavailable without a host-based connection, says why and offers New connection", async () => {
      mockedDiscover.mockResolvedValue([]);
      mockConnections = [
        {
          id: "local",
          name: "local",
          folderId: null,
          config: { type: "local", config: {} },
        } as unknown as SavedConnection,
      ];
      const openConnectionEditorTab = vi.fn();
      useAppStore.setState({ openConnectionEditorTab });
      await renderSettings();
      const btn = q("import-migration-csv-btn") as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
      const hint = q("import-migration-csv-needs-template")!;
      expect(hint.textContent).toBe(FLEET_NEEDS_TEMPLATE_HINT);
      expect(btn.getAttribute("aria-describedby")).toBe(hint.id);
      await act(async () => {
        btn.click();
      });
      expect(mockedOpen).not.toHaveBeenCalled();
      await act(async () => {
        q("import-migration-csv-new-connection")!.click();
      });
      expect(openConnectionEditorTab).toHaveBeenCalledWith("new");
    });

    it("is available, without the hint, once a host-based connection exists", async () => {
      mockedDiscover.mockResolvedValue([]);
      await renderSettings();
      expect((q("import-migration-csv-btn") as HTMLButtonElement).disabled).toBe(false);
      expect(q("import-migration-csv-needs-template")).toBeNull();
      expect(q("import-migration-csv-new-connection")).toBeNull();
    });
  });

  it("names the accepted inventory format on the page (#6813)", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    openHelp("import-migration-csv-help");
    expect(document.querySelector('[data-testid="import-migration-csv-format"]')?.textContent).toBe(
      INVENTORY_FORMAT_HINT
    );
  });

  it("shows and logs why an inventory file could not be read (#6813)", async () => {
    mockedDiscover.mockResolvedValue([]);
    mockedOpen.mockResolvedValue("/tmp/hosts.csv");
    mockedInventory.mockRejectedValue({
      code: "file_operation_failed",
      message: "line 4: it is not a text file",
    });
    const error = vi.spyOn(toast, "error");
    await renderSettings();
    await act(async () => {
      q("import-migration-csv-btn")!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(error).toHaveBeenCalledWith(
      "Couldn't read hosts.csv",
      expect.objectContaining({ description: "line 4: it is not a text file" })
    );
    expect(vi.mocked(frontendError)).toHaveBeenCalledWith(
      "import_migration",
      expect.stringContaining("line 4: it is not a text file")
    );
  });

  it("shows why a connections file could not be read (#6813)", async () => {
    mockedDiscover.mockResolvedValue([]);
    mockedOpen.mockResolvedValue("/tmp/connections.json");
    mockedRead.mockRejectedValue(new Error("permission denied"));
    const error = vi.spyOn(toast, "error");
    await renderSettings();
    await act(async () => {
      q("import-migration-json-import-btn")!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(error).toHaveBeenCalledWith(
      "Couldn't read connections.json",
      expect.objectContaining({ description: "permission denied" })
    );
  });

  it("imports a connections JSON file through the store's import dialog", async () => {
    mockedDiscover.mockResolvedValue([]);
    mockedOpen.mockResolvedValue("/tmp/connections.json");
    mockedRead.mockResolvedValue('{"version":"1"}');
    const setImportDialog = vi.fn();
    useAppStore.setState({ setImportDialog });
    await renderSettings();
    await act(async () => {
      q("import-migration-json-import-btn")!.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockedRead).toHaveBeenCalledWith("/tmp/connections.json");
    expect(setImportDialog).toHaveBeenCalledWith(true, '{"version":"1"}', "connections.json");
  });

  it("does nothing when the JSON file picker is cancelled", async () => {
    mockedDiscover.mockResolvedValue([]);
    mockedOpen.mockResolvedValue(null);
    const setImportDialog = vi.fn();
    useAppStore.setState({ setImportDialog });
    await renderSettings();
    await act(async () => {
      q("import-migration-json-import-btn")!.click();
    });
    expect(mockedRead).not.toHaveBeenCalled();
    expect(setImportDialog).not.toHaveBeenCalled();
  });

  it("opens the export dialog through the store", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    expect(useAppStore.getState().exportDialogOpen).toBe(false);
    await act(async () => {
      q("import-migration-json-export-btn")!.click();
    });
    expect(useAppStore.getState().exportDialogOpen).toBe(true);
  });

  it("links to Settings → Backup & restore", async () => {
    mockedDiscover.mockResolvedValue([]);
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    await renderSettings();
    await act(async () => {
      q("import-migration-backup-link")!.click();
    });
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "backup" });
  });

  it("points from the connections export to Back up or move everything (#6480)", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    expect(q("import-migration-json-backup-line")?.textContent).toBe(
      "To move everything, including settings, use Back up or move everything below."
    );
    expect(q("import-migration-json-backup-link")).toBeNull();
  });

  it("links to Backup & restore once (#6733)", async () => {
    mockedDiscover.mockResolvedValue([]);
    await renderSettings();
    const links = Array.from(
      container.querySelectorAll('[data-testid="import-migration-settings"] button')
    ).filter((b) => b.textContent === "Open backup & restore");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("data-testid")).toBe("import-migration-backup-link");
  });

  describe("two groups, detected sources first (#6581)", () => {
    it("splits the page into From another tool and Between termiHub installs", async () => {
      mockedDiscover.mockResolvedValue([]);
      await renderSettings();
      expect(q("import-migration-from-tool-heading")?.textContent).toBe("From another tool");
      expect(q("import-migration-between-installs-heading")?.textContent).toBe(
        "Between termiHub installs"
      );
      // From another tool comes first on the page.
      const groups = Array.from(
        container.querySelectorAll('[data-testid="import-migration-settings"] > section')
      ).map((el) => el.getAttribute("data-testid"));
      expect(groups).toEqual(["import-migration-from-tool", "import-migration-between-installs"]);
      expect(sectionsIn("import-migration-from-tool")).toEqual([
        "import-migration-mobaxterm",
        "import-migration-putty",
        "import-migration-ssh-config",
        "import-migration-inventory",
      ]);
      expect(sectionsIn("import-migration-between-installs")).toEqual([
        "import-migration-json",
        "import-migration-automations",
        "import-migration-workspaces",
        "import-migration-settings-only",
        "import-migration-shortcuts",
        "import-migration-themes",
        "import-migration-backup",
      ]);
    });

    it("carries the deep-link anchors the sidebars use", async () => {
      mockedDiscover.mockResolvedValue([]);
      await renderSettings();
      expect(q("import-migration-from-tool")?.dataset.settingsAnchor).toBe(IMPORT_FROM_TOOL_ANCHOR);
      expect(q("import-migration-between-installs")?.dataset.settingsAnchor).toBe(
        IMPORT_BETWEEN_INSTALLS_ANCHOR
      );
      expect(q("import-migration-automations")?.dataset.settingsAnchor).toBe(
        IMPORT_AUTOMATIONS_ANCHOR
      );
      expect(q("import-migration-workspaces")?.dataset.settingsAnchor).toBe(
        IMPORT_WORKSPACES_ANCHOR
      );
    });

    it("puts the found MobaXterm hint before the button", async () => {
      mockedDiscover.mockResolvedValue([{ path: "C:\\MobaXterm.ini", source: "installed" }]);
      await renderSettings();
      const section = q("import-migration-mobaxterm")!;
      expect(section.dataset.detected).toBe("true");
      const hint = q("import-migration-mobaxterm-hint")!;
      const button = q("import-migration-mobaxterm-btn")!;
      expect(hint.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("moves ~/.ssh/config to the top with its host count when it has hosts", async () => {
      mockedDiscover.mockResolvedValue([]);
      mockedSshConfig.mockResolvedValue(sshHosts(3));
      await renderSettings();
      expect(sectionsIn("import-migration-from-tool")).toEqual([
        "import-migration-ssh-config",
        "import-migration-mobaxterm",
        "import-migration-putty",
        "import-migration-inventory",
      ]);
      expect(q("import-migration-ssh-config-hint")?.textContent).toContain(
        "Found 3 hosts in ~/.ssh/config"
      );
    });

    it("says 1 host, not 1 hosts", async () => {
      mockedDiscover.mockResolvedValue([]);
      mockedSshConfig.mockResolvedValue(sshHosts(1));
      await renderSettings();
      expect(q("import-migration-ssh-config-hint")?.textContent).toContain("Found 1 host in");
    });

    it("keeps MobaXterm first when both sources are found", async () => {
      mockedDiscover.mockResolvedValue([{ path: "C:\\MobaXterm.ini", source: "installed" }]);
      mockedSshConfig.mockResolvedValue(sshHosts(2));
      await renderSettings();
      expect(sectionsIn("import-migration-from-tool")).toEqual([
        "import-migration-mobaxterm",
        "import-migration-ssh-config",
        "import-migration-putty",
        "import-migration-inventory",
      ]);
    });

    it("shows no ~/.ssh/config hint when it has no hosts or cannot be read", async () => {
      mockedDiscover.mockResolvedValue([]);
      mockedSshConfig.mockRejectedValue("boom");
      await renderSettings();
      expect(q("import-migration-ssh-config-hint")).toBeNull();
      expect(sectionsIn("import-migration-from-tool")[0]).toBe("import-migration-mobaxterm");
    });

    describe("PuTTY (#6583)", () => {
      it("counts the saved PuTTY sessions found on this computer and moves PuTTY first", async () => {
        mockedDiscover.mockResolvedValue([{ path: "C:\\MobaXterm.ini", source: "installed" }]);
        mockedSshConfig.mockResolvedValue(sshHosts(2));
        mockedPutty.mockResolvedValue(14);
        await renderSettings();
        expect(q("import-migration-putty-hint")?.textContent).toBe(
          "Found 14 PuTTY sessions on this computer."
        );
        expect(q("import-migration-putty")?.dataset.detected).toBe("true");
        expect(sectionsIn("import-migration-from-tool")).toEqual([
          "import-migration-putty",
          "import-migration-mobaxterm",
          "import-migration-ssh-config",
          "import-migration-inventory",
        ]);
      });

      it("says 1 PuTTY session, not 1 sessions", async () => {
        mockedDiscover.mockResolvedValue([]);
        mockedPutty.mockResolvedValue(1);
        await renderSettings();
        expect(q("import-migration-putty-hint")?.textContent).toBe(
          "Found 1 PuTTY session on this computer."
        );
      });

      it("offers a .reg export when nothing is found or discovery fails", async () => {
        mockedDiscover.mockResolvedValue([]);
        mockedPutty.mockRejectedValue("boom");
        await renderSettings();
        expect(q("import-migration-putty-hint")?.textContent).toContain(
          "No saved PuTTY sessions were found on this computer"
        );
        expect(q("import-migration-putty")?.dataset.detected).toBeUndefined();
      });

      it("opens the PuTTY import dialog through the store", async () => {
        mockedDiscover.mockResolvedValue([]);
        await renderSettings();
        expect(useAppStore.getState().puttyImportOpen).toBe(false);
        await act(async () => {
          q("import-migration-putty-btn")!.click();
        });
        expect(useAppStore.getState().puttyImportOpen).toBe(true);
      });
    });
  });

  describe("a newer termiHub's data is locked (#9383)", () => {
    /** Lock `files` the way the backend reports it: a `newerVersion` warning each. */
    function lock(...files: string[]) {
      useAppStore.setState({
        recoveryWarnings: files.map((fileName) => ({
          fileName,
          message: "m",
          details: null,
          kind: "newerVersion" as const,
        })),
      });
    }

    const CONNECTION_IMPORTERS = [
      "import-migration-mobaxterm-btn",
      "import-migration-putty-btn",
      "import-migration-ssh-config-btn",
      "import-migration-csv-btn",
      "import-migration-json-import-btn",
    ];
    const CONNECTIONS_REASON =
      "Your connections were saved by a newer termiHub. Get the latest version to add more.";

    /** Off with a reason: reachable by Tab (not natively disabled) and saying why. */
    function expectOffWithReason(testid: string, reason: string) {
      const btn = q(testid)!;
      expect(btn.getAttribute("aria-disabled"), testid).toBe("true");
      expect(btn.hasAttribute("disabled"), testid).toBe(false);
      expect(q(`${testid}-reason`)?.textContent, testid).toBe(reason);
    }

    beforeEach(() => mockedDiscover.mockResolvedValue([]));

    it("turns every connection importer off with the reason, before it starts", async () => {
      lock("connections.json");
      await renderSettings();
      for (const testid of CONNECTION_IMPORTERS) expectOffWithReason(testid, CONNECTIONS_REASON);

      await act(async () => {
        for (const testid of CONNECTION_IMPORTERS) q(testid)!.click();
      });
      const state = useAppStore.getState();
      expect(state.mobaxtermImportOpen).toBe(false);
      expect(state.puttyImportOpen).toBe(false);
      expect(mockedOpen).not.toHaveBeenCalled();
      expect(document.querySelector('[data-testid="bulk-ssh-import-dialog"]')).toBeNull();
      // Exporting what this version shows still works; workspaces are not locked.
      expect(q("import-migration-json-export-btn")?.getAttribute("aria-disabled")).toBeNull();
      expect(q("import-migration-workspaces-import-btn")?.getAttribute("aria-disabled")).toBeNull();
    });

    it("turns the onboarding's New connection off too", async () => {
      mockConnections = [];
      lock("connections.json");
      await renderSettings();
      expectOffWithReason("import-migration-csv-new-connection", CONNECTIONS_REASON);
    });

    it("turns the workspace import off when the workspaces are locked", async () => {
      lock("workspaces.json");
      await renderSettings();
      expectOffWithReason(
        "import-migration-workspaces-import-btn",
        "Your workspaces were saved by a newer termiHub. Get the latest version to add more."
      );
      expect(q("import-migration-mobaxterm-btn")?.getAttribute("aria-disabled")).toBeNull();
    });

    it("says why at the top, with a link that reopens the recovery dialog", async () => {
      lock("connections.json", "workspaces.json");
      await renderSettings();
      expect(q("import-migration-locked")?.textContent).toContain(
        "Your connections and workspaces were saved by a newer termiHub"
      );
      expect(useAppStore.getState().recoveryDialogOpen).toBe(false);
      act(() => q("import-migration-locked-details")!.click());
      expect(useAppStore.getState().recoveryDialogOpen).toBe(true);
    });

    it("shows no locked state and leaves the importers on otherwise", async () => {
      lock("tunnels.json");
      await renderSettings();
      expect(q("import-migration-locked")).toBeNull();
      for (const testid of CONNECTION_IMPORTERS) {
        expect(q(testid)?.getAttribute("aria-disabled"), testid).toBeNull();
      }
    });
  });
});
