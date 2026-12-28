import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  listConfigFiles: vi.fn(() => Promise.resolve([])),
  getConfigDir: vi.fn(() => Promise.resolve("/home/me/.config/termihub")),
  localOpenFolder: vi.fn(() => Promise.resolve()),
  exportConfigToPortable: vi.fn(() =>
    Promise.resolve({ filesCopied: ["connections.json"], warnings: [], safetyCopyDir: null })
  ),
  importConfigFromPortable: vi.fn(() =>
    Promise.resolve({
      filesCopied: ["connections.json"],
      warnings: [],
      safetyCopyDir: "/home/me/.config/termihub/portable-import-safety/x",
    })
  ),
  restartAfterBackupRestore: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/utils/appRestartGuard", () => ({
  confirmAppRestart: vi.fn(() => Promise.resolve(true)),
}));

// The shared data-location row reads its folder through this hook; mocking it
// keeps the migration tests' one-shot listConfigFiles mocks for the pickers.
const location = vi.hoisted(() => ({
  value: {
    dir: "/home/me/.config/termihub" as string | null,
    files: [] as { name: string; label: string; present: boolean }[],
    error: null as string | null,
  },
}));
vi.mock("./useConfigLocation", () => ({ useConfigLocation: () => location.value }));

import { PortableModeSettings } from "./PortableModeSettings";

describe("PortableModeSettings", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    location.value = { dir: "/home/me/.config/termihub", files: [], error: null };
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the settings section", async () => {
    await act(async () => {
      root.render(<PortableModeSettings />);
    });
    expect(container.querySelector('[data-testid="portable-mode-settings"]')).not.toBeNull();
  });

  it("shows Inactive status in installed mode", async () => {
    useAppStore.setState({ isPortableMode: false, portableDataDir: null });
    await act(async () => {
      root.render(<PortableModeSettings />);
    });
    const status = container.querySelector('[data-testid="portable-mode-status"]');
    expect(status).not.toBeNull();
    expect(status!.textContent).toContain("Inactive");
  });

  it("shows the shared data-location row in installed mode (#7140, #8405)", async () => {
    useAppStore.setState({ isPortableMode: false, portableDataDir: null });
    await act(async () => {
      root.render(<PortableModeSettings />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    const path = container.querySelector('[data-testid="stored-data-location-path"]');
    expect(path?.textContent).toBe("/home/me/.config/termihub");
    expect(container.querySelector('[data-testid="stored-data-location-copy"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="stored-data-location-reveal"]')).not.toBeNull();
  });

  it("shows Active status in portable mode", async () => {
    useAppStore.setState({ isPortableMode: true, portableDataDir: "/tmp/portable/data" });
    await act(async () => {
      root.render(<PortableModeSettings />);
    });
    const status = container.querySelector('[data-testid="portable-mode-status"]');
    expect(status).not.toBeNull();
    expect(status!.textContent).toContain("Active");
  });

  it("shows the portable data folder in the shared data-location row (#8405)", async () => {
    location.value = { dir: "/tmp/portable/data", files: [], error: null };
    useAppStore.setState({ isPortableMode: true, portableDataDir: "/tmp/portable/data" });
    await act(async () => {
      root.render(<PortableModeSettings />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    const path = container.querySelector('[data-testid="stored-data-location-path"]');
    expect(path?.textContent).toBe("/tmp/portable/data");
    expect(container.querySelector('[data-testid="stored-data-location-copy"]')).not.toBeNull();
    // The bespoke, truncated "Data path" line is gone.
    expect(container.querySelector('[data-testid="portable-data-dir"]')).toBeNull();
    expect(container.querySelector('[data-testid="installed-data-dir"]')).toBeNull();
  });

  it("shows info box about enabling portable mode in installed mode", async () => {
    useAppStore.setState({ isPortableMode: false });
    await act(async () => {
      root.render(<PortableModeSettings />);
    });
    const text = container.textContent ?? "";
    expect(text).toContain("portable.marker");
    expect(text).toContain("data/");
  });

  it("shows export and import buttons", async () => {
    await act(async () => {
      root.render(<PortableModeSettings />);
    });
    expect(container.querySelector('[data-testid="export-config-btn"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="import-config-btn"]')).not.toBeNull();
  });

  it("lists the data folder's files by name, with the filename muted (#8405)", async () => {
    location.value = {
      dir: "/data",
      files: [
        { name: "connections.json", label: "Connections", present: true },
        { name: "embedded_servers.json", label: "Embedded servers", present: false },
      ],
      error: null,
    };
    useAppStore.setState({ isPortableMode: true, portableDataDir: "/data" });

    await act(async () => {
      root.render(<PortableModeSettings />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const files = container.querySelector('[data-testid="stored-data-location-files"]');
    const labels = [...(files?.querySelectorAll(".portable-mode__file-label") ?? [])];
    expect(labels.map((l) => l.textContent)).toEqual(["Connections"]);
    expect(files?.textContent).toContain("connections.json");
    // What is not created yet still shows, on one line (#9837).
    expect(files?.textContent).toContain("Not created yet: Embedded servers");
  });

  it("ends both picker buttons in an ellipsis (#8405)", async () => {
    await act(async () => {
      root.render(<PortableModeSettings />);
    });
    expect(container.querySelector('[data-testid="export-config-btn"]')?.textContent).toBe(
      "Export to directory…"
    );
    expect(container.querySelector('[data-testid="import-config-btn"]')?.textContent).toBe(
      "Import from directory…"
    );
  });

  describe("config migration (#5304, #9837)", () => {
    const LIVE = "/home/me/.config/termihub";
    const STICK = "/media/usb/termihub/data";
    const f = (name: string, label: string, present: boolean) => ({ name, label, present });

    async function setup(listings: Record<string, ReturnType<typeof f>[]>) {
      const dialog = await import("@tauri-apps/plugin-dialog");
      const api = await import("@/services/api");
      const guard = await import("@/utils/appRestartGuard");
      vi.mocked(api.listConfigFiles).mockImplementation((dir: string) =>
        Promise.resolve(listings[dir] ?? [])
      );
      return {
        open: vi.mocked(dialog.open),
        listConfigFiles: vi.mocked(api.listConfigFiles),
        exportConfigToPortable: vi.mocked(api.exportConfigToPortable),
        importConfigFromPortable: vi.mocked(api.importConfigFromPortable),
        restart: vi.mocked(api.restartAfterBackupRestore),
        confirmAppRestart: vi.mocked(guard.confirmAppRestart),
      };
    }

    // The dialogs are portalled to the document body.
    const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);

    async function clickTestId(testId: string) {
      await act(async () => {
        q<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
      });
    }

    function fileCheckbox(name: string) {
      return q<HTMLButtonElement>(`[role="checkbox"][aria-label="${name}"]`)!;
    }

    function rowOf(name: string) {
      return fileCheckbox(name).closest("label")!;
    }

    async function renderPanel() {
      await act(async () => {
        root.render(<PortableModeSettings />);
      });
    }

    it("a cancelled picker lists nothing, opens no dialog and copies nothing", async () => {
      const m = await setup({});
      m.open.mockResolvedValueOnce(null);
      await renderPanel();

      await clickTestId("export-config-btn");

      expect(m.open).toHaveBeenCalledWith({ directory: true, multiple: false });
      expect(m.listConfigFiles).not.toHaveBeenCalled();
      expect(q('[data-testid="migration-dialog"]')).toBeNull();
      expect(m.exportConfigToPortable).not.toHaveBeenCalled();
    });

    it("export offers what exists here and marks files already at the destination as replaced", async () => {
      const m = await setup({
        [LIVE]: [
          f("connections.json", "Connections", true),
          f("automations.json", "Automations", true),
          f("macros.json", "Macros", false),
        ],
        [STICK]: [
          f("connections.json", "Connections", true),
          f("automations.json", "Automations", false),
          f("macros.json", "Macros", false),
        ],
      });
      m.open.mockResolvedValueOnce(STICK);
      await renderPanel();

      await clickTestId("export-config-btn");

      // Present here: offered and ticked, also when the destination has it.
      expect(fileCheckbox("connections.json").disabled).toBe(false);
      expect(fileCheckbox("connections.json").getAttribute("aria-checked")).toBe("true");
      expect(rowOf("connections.json").textContent).toContain("will be replaced");
      expect(rowOf("connections.json").textContent).not.toContain("not");
      expect(fileCheckbox("automations.json").getAttribute("aria-checked")).toBe("true");
      expect(rowOf("automations.json").textContent).not.toContain("will be replaced");
      // Missing here: not offered.
      expect(fileCheckbox("macros.json").disabled).toBe(true);
      expect(rowOf("macros.json").textContent).toContain("not created yet");

      await clickTestId("migration-confirm");

      expect(m.exportConfigToPortable).toHaveBeenCalledWith(STICK, [
        "connections.json",
        "automations.json",
      ]);
      expect(q('[data-testid="migration-dialog"]')).toBeNull();
      expect(q('[data-testid="migration-result"]')!.textContent).toBe(
        `Copied Connections to ${STICK}.`
      );
    });

    it("says what was copied in plain words", async () => {
      const m = await setup({
        [LIVE]: ["a", "b", "c", "d"].map((n) => f(`${n}.json`, n.toUpperCase(), true)),
      });
      m.open.mockResolvedValueOnce(STICK);
      m.exportConfigToPortable.mockResolvedValueOnce({
        filesCopied: ["a.json", "b.json", "c.json", "d.json"],
        warnings: [],
        safetyCopyDir: null,
      });
      await renderPanel();
      await clickTestId("export-config-btn");
      await clickTestId("migration-confirm");

      const text = q('[data-testid="migration-result"]')!.textContent;
      expect(text).toBe(`Copied A, B and 2 more to ${STICK}.`);
      expect(text).not.toContain("file(s)");
    });

    it("a failed export shows the error in the dialog, which stays open", async () => {
      const m = await setup({ [LIVE]: [f("connections.json", "Connections", true)] });
      m.open.mockResolvedValueOnce(STICK);
      m.exportConfigToPortable.mockRejectedValueOnce({
        code: "io_error",
        message: "target directory is read-only",
      });
      await renderPanel();
      await clickTestId("export-config-btn");
      await clickTestId("migration-confirm");

      expect(q('[data-testid="migration-dialog"]')).not.toBeNull();
      const error = q('[data-testid="migration-dialog-error"]')!.textContent;
      expect(error).toContain("target directory is read-only");
      expect(error).not.toContain("[object Object]");
      expect(q<HTMLButtonElement>('[data-testid="migration-confirm"]')!.disabled).toBe(false);
    });

    it.each(["export-config-btn", "import-config-btn"])(
      "a failed listing of the picked directory renders a failure result (%s)",
      async (button) => {
        const m = await setup({});
        m.open.mockResolvedValueOnce("/unreadable");
        m.listConfigFiles.mockRejectedValue({ code: "io", message: "permission denied" });
        await renderPanel();

        await clickTestId(button);

        expect(q('[data-testid="migration-dialog"]')).toBeNull();
        expect(q('[data-testid="migration-result"]')!.textContent).toBe("permission denied");
        expect(m.exportConfigToPortable).not.toHaveBeenCalled();
        expect(m.importConfigFromPortable).not.toHaveBeenCalled();
      }
    );

    const importListings = {
      [STICK]: [
        f("connections.json", "Connections", true),
        f("schedules.json", "Schedules", true),
        f("macros.json", "Macros", false),
      ],
      [LIVE]: [
        f("connections.json", "Connections", true),
        f("schedules.json", "Schedules", false),
        f("macros.json", "Macros", true),
      ],
    };

    it("import offers what is in the folder and never copies before a confirmation", async () => {
      const m = await setup(importListings);
      m.open.mockResolvedValueOnce(STICK);
      await renderPanel();
      await clickTestId("import-config-btn");

      expect(fileCheckbox("connections.json").getAttribute("aria-checked")).toBe("true");
      expect(rowOf("connections.json").textContent).toContain("will be replaced");
      expect(fileCheckbox("macros.json").disabled).toBe(true);
      expect(rowOf("macros.json").textContent).toContain("not in this folder");

      await clickTestId("migration-confirm");

      // The danger confirmation names what gets replaced and what is added.
      expect(m.importConfigFromPortable).not.toHaveBeenCalled();
      expect(q('[data-testid="migration-import-replaces"]')!.textContent).toContain(
        "replaces your current Connections"
      );
      expect(q('[data-testid="migration-import-adds"]')!.textContent).toContain("Schedules");
    });

    it("cancelling the confirmation imports nothing", async () => {
      const m = await setup(importListings);
      m.open.mockResolvedValueOnce(STICK);
      await renderPanel();
      await clickTestId("import-config-btn");
      await clickTestId("migration-confirm");

      await clickTestId("migration-import-confirm-cancel");

      expect(m.importConfigFromPortable).not.toHaveBeenCalled();
      expect(m.restart).not.toHaveBeenCalled();
    });

    it("a confirmed import asks the windows, stages the files and restarts", async () => {
      const m = await setup(importListings);
      m.open.mockResolvedValueOnce(STICK);
      await renderPanel();
      await clickTestId("import-config-btn");
      await clickTestId("migration-confirm");

      await clickTestId("migration-import-confirm-confirm");

      expect(m.confirmAppRestart).toHaveBeenCalledWith("restoreAndRestart");
      expect(m.importConfigFromPortable).toHaveBeenCalledWith(STICK, [
        "connections.json",
        "schedules.json",
      ]);
      expect(m.restart).toHaveBeenCalledTimes(1);
      expect(m.importConfigFromPortable.mock.invocationCallOrder[0]).toBeLessThan(
        m.restart.mock.invocationCallOrder[0]
      );
    });

    it("a refused restart consent imports nothing", async () => {
      const m = await setup(importListings);
      m.confirmAppRestart.mockResolvedValueOnce(false);
      m.open.mockResolvedValueOnce(STICK);
      await renderPanel();
      await clickTestId("import-config-btn");
      await clickTestId("migration-confirm");
      await clickTestId("migration-import-confirm-confirm");

      expect(m.importConfigFromPortable).not.toHaveBeenCalled();
      expect(m.restart).not.toHaveBeenCalled();
    });

    it("a failed import shows the error in the dialog and does not restart", async () => {
      const m = await setup(importListings);
      m.open.mockResolvedValueOnce(STICK);
      m.importConfigFromPortable.mockRejectedValueOnce(new Error("schedules.json is not valid"));
      await renderPanel();
      await clickTestId("import-config-btn");
      await clickTestId("migration-confirm");
      await clickTestId("migration-import-confirm-confirm");

      expect(m.restart).not.toHaveBeenCalled();
      expect(q('[data-testid="migration-dialog-error"]')!.textContent).toContain(
        "schedules.json is not valid"
      );
      expect(q('[data-testid="migration-dialog"]')).not.toBeNull();
    });

    it("Cancel closes the migration dialog without copying", async () => {
      const m = await setup(importListings);
      m.open.mockResolvedValueOnce(STICK);
      await renderPanel();
      await clickTestId("import-config-btn");

      await clickTestId("migration-cancel");

      expect(q('[data-testid="migration-dialog"]')).toBeNull();
      expect(m.importConfigFromPortable).not.toHaveBeenCalled();
    });

    it("unticking every file disables the confirm button", async () => {
      const m = await setup(importListings);
      m.open.mockResolvedValueOnce(STICK);
      await renderPanel();
      await clickTestId("import-config-btn");

      await act(async () => {
        fileCheckbox("connections.json").click();
      });
      await act(async () => {
        fileCheckbox("schedules.json").click();
      });

      expect(q<HTMLButtonElement>('[data-testid="migration-confirm"]')!.disabled).toBe(true);
    });
  });
});
