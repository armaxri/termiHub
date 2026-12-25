import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ExportDialog, exportScopeText } from "./ExportDialog";

vi.mock("@/services/api", () => ({
  exportConnectionsEncrypted: vi.fn(),
  saveExportFile: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: vi.fn(),
}));

import { exportConnectionsEncrypted, saveExportFile } from "@/services/api";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";

const mockedExport = vi.mocked(exportConnectionsEncrypted);
const mockedSave = vi.mocked(save);
const mockedWrite = vi.mocked(saveExportFile);
const mockedWebviewWrite = vi.mocked(writeTextFile);

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

describe("ExportDialog", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("does not render when closed", () => {
    act(() => root.render(<ExportDialog />));
    expect(document.querySelector(".ui-modal")).toBeNull();
  });

  it("renders through the Modal primitive when open", () => {
    useAppStore.setState({ exportDialogOpen: true });
    act(() => root.render(<ExportDialog />));

    expect(document.querySelector(".ui-modal")).not.toBeNull();
    expect(query("export-dialog-title")).not.toBeNull();
    expect(query("export-submit")).not.toBeNull();
  });

  it("fires the export action (plain mode) on submit", async () => {
    mockedExport.mockResolvedValueOnce("{}");
    mockedSave.mockResolvedValueOnce("/tmp/out.json");
    mockedWrite.mockResolvedValueOnce(undefined);
    useAppStore.setState({ exportDialogOpen: true });

    act(() => root.render(<ExportDialog />));

    const submit = query("export-submit") as HTMLButtonElement;
    await act(async () => {
      submit.click();
    });

    expect(mockedExport).toHaveBeenCalledWith(null, null, null);
  });

  // #7687: the export is saved atomically by the backend, never truncated in
  // place by the webview's writeTextFile.
  it("saves the export through the atomic backend save, not writeTextFile", async () => {
    mockedExport.mockResolvedValueOnce('{"version":"1"}');
    mockedSave.mockResolvedValueOnce("/tmp/out.json");
    mockedWrite.mockResolvedValueOnce(undefined);
    useAppStore.setState({ exportDialogOpen: true });
    act(() => root.render(<ExportDialog />));

    await act(async () => {
      (query("export-submit") as HTMLButtonElement).click();
    });

    expect(mockedWrite).toHaveBeenCalledWith("/tmp/out.json", '{"version":"1"}', {
      private: true,
    });
    expect(mockedWebviewWrite).not.toHaveBeenCalled();
    expect(useAppStore.getState().exportDialogOpen).toBe(false);
  });

  it("shows a failed save in place and keeps the dialog open (#7687)", async () => {
    mockedExport.mockResolvedValueOnce("{}");
    mockedSave.mockResolvedValueOnce("/tmp/out.json");
    mockedWrite.mockRejectedValueOnce(
      "Could not save out.json: disk full. The file that was there is left unchanged."
    );
    useAppStore.setState({ exportDialogOpen: true });
    act(() => root.render(<ExportDialog />));

    await act(async () => {
      (query("export-submit") as HTMLButtonElement).click();
    });

    expect(query("export-error")?.textContent).toContain("left unchanged");
    expect(useAppStore.getState().exportDialogOpen).toBe(true);
  });

  it("explains that plain mode exports shared credentials by name only", () => {
    useAppStore.setState({ exportDialogOpen: true });
    act(() => root.render(<ExportDialog />));

    expect(query("export-plain-hint")?.textContent).toContain("Shared credentials");
  });

  it("puts each option's description inside its own option (#6480)", () => {
    useAppStore.setState({ exportDialogOpen: true });
    act(() => root.render(<ExportDialog />));

    const plain = query("export-mode-plain")!;
    const encrypted = query("export-mode-encrypted")!;
    expect(plain.contains(query("export-plain-hint"))).toBe(true);
    expect(encrypted.contains(query("export-encrypted-hint"))).toBe(true);
    expect(encrypted.contains(query("export-plain-hint"))).toBe(false);
    // Both descriptions are always shown, so each can be read before choosing.
    act(() => encrypted.click());
    expect(plain.contains(query("export-plain-hint"))).toBe(true);
  });

  it("says what the file holds (#6480)", () => {
    useAppStore.setState({ exportDialogOpen: true });
    act(() => root.render(<ExportDialog />));

    expect(query("export-scope")?.textContent).toContain(
      "Automations and settings are not included."
    );
  });

  describe("exportScopeText (#6480)", () => {
    it("counts connections, folders and remote agents", () => {
      expect(exportScopeText(12, 3, 2)).toBe(
        "Exports 12 connections in 3 folders and 2 remote agents. " +
          "Automations and settings are not included."
      );
    });

    it("uses the singular for one of each", () => {
      expect(exportScopeText(1, 1, 1)).toBe(
        "Exports 1 connection in 1 folder and 1 remote agent. " +
          "Automations and settings are not included."
      );
    });

    it("leaves out folders and agents when there are none", () => {
      expect(exportScopeText(4, 0, 0)).toBe(
        "Exports 4 connections. Automations and settings are not included."
      );
    });
  });

  describe("master-password re-authentication (#3598)", () => {
    function setInput(testId: string, value: string) {
      const input = query(testId) as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      act(() => {
        setter.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }

    function chooseEncrypted() {
      const radio = query("export-mode-encrypted") as HTMLElement;
      act(() => radio.click());
    }

    function openWith(mode: "master_password" | "os_keychain" | "none") {
      useAppStore.setState({
        exportDialogOpen: true,
        credentialStoreStatus: { mode, status: "unlocked" },
      });
      act(() => root.render(<ExportDialog />));
    }

    it("shows the master-password field only with credentials in master-password mode", () => {
      openWith("master_password");
      expect(query("export-master-password")).toBeNull();
      chooseEncrypted();
      expect(query("export-master-password")).not.toBeNull();
    });

    it("does not show the master-password field in OS-keychain mode", () => {
      openWith("os_keychain");
      chooseEncrypted();
      expect(query("export-password")).not.toBeNull();
      expect(query("export-master-password")).toBeNull();
    });

    it("does not show the master-password field when credential storage is off", () => {
      openWith("none");
      chooseEncrypted();
      expect(query("export-master-password")).toBeNull();
    });

    it("requires the master password before exporting", () => {
      openWith("master_password");
      chooseEncrypted();
      setInput("export-password", "export-passphrase");
      setInput("export-confirm-password", "export-passphrase");
      expect((query("export-submit") as HTMLButtonElement).disabled).toBe(true);
      setInput("export-master-password", "master-pw");
      expect((query("export-submit") as HTMLButtonElement).disabled).toBe(false);
    });

    it("passes the master password to the export and clears it afterwards", async () => {
      mockedExport.mockResolvedValueOnce("{}");
      mockedSave.mockResolvedValueOnce("/tmp/out.json");
      mockedWrite.mockResolvedValueOnce(undefined);
      openWith("master_password");
      chooseEncrypted();
      setInput("export-master-password", "master-pw");
      setInput("export-password", "export-passphrase");
      setInput("export-confirm-password", "export-passphrase");

      await act(async () => {
        (query("export-submit") as HTMLButtonElement).click();
      });

      expect(mockedExport).toHaveBeenCalledWith("export-passphrase", null, "master-pw");
      expect(mockedWrite).toHaveBeenCalledWith("/tmp/out.json", "{}", { private: true });
    });

    it("shows the backend error, writes nothing, and clears the master password", async () => {
      mockedExport.mockRejectedValueOnce(new Error("The master password is incorrect."));
      openWith("master_password");
      chooseEncrypted();
      setInput("export-master-password", "wrong");
      setInput("export-password", "export-passphrase");
      setInput("export-confirm-password", "export-passphrase");

      await act(async () => {
        (query("export-submit") as HTMLButtonElement).click();
      });

      expect(mockedSave).not.toHaveBeenCalled();
      expect(mockedWrite).not.toHaveBeenCalled();
      expect(query("export-error")?.textContent).toContain("master password is incorrect");
      expect((query("export-master-password") as HTMLInputElement).value).toBe("");
    });

    // #8646: the export passphrase follows the backup's rules.
    it("asks for at least 12 characters, live under the first field", () => {
      openWith("os_keychain");
      chooseEncrypted();
      setInput("export-password", "elevenchars");
      setInput("export-confirm-password", "elevenchars");
      const hint = query("export-password-hint")!;
      expect(hint.textContent).toBe("1 more character needed (at least 12).");
      expect(query("export-password-field")!.contains(hint)).toBe(true);
      expect(query("export-password-confirm-field")?.contains(hint)).toBeFalsy();
      expect((query("export-submit") as HTMLButtonElement).disabled).toBe(true);
      setInput("export-password", "twelve-chars");
      setInput("export-confirm-password", "twelve-chars");
      expect((query("export-submit") as HTMLButtonElement).disabled).toBe(false);
    });

    it("shows the strength meter once the minimum is met", () => {
      openWith("none");
      chooseEncrypted();
      setInput("export-password", "correct horse battery staple");
      expect(query("export-password-strength")).not.toBeNull();
    });

    it("refuses the master password, on the field it is about", () => {
      openWith("master_password");
      chooseEncrypted();
      setInput("export-master-password", "master-password-1");
      setInput("export-password", "master-password-1");
      setInput("export-confirm-password", "master-password-1");
      const error = query("export-password-same-as-master")!;
      expect(error.textContent).toBe(
        "The export passphrase must be different from your master password."
      );
      expect(query("export-password-field")!.contains(error)).toBe(true);
      expect((query("export-submit") as HTMLButtonElement).disabled).toBe(true);
      setInput("export-password", "another-passphrase");
      setInput("export-confirm-password", "another-passphrase");
      expect(query("export-password-same-as-master")).toBeNull();
      expect((query("export-submit") as HTMLButtonElement).disabled).toBe(false);
    });

    it("shows the mismatch under the confirmation field", () => {
      openWith("none");
      chooseEncrypted();
      setInput("export-password", "export-passphrase");
      setInput("export-confirm-password", "different");
      const mismatch = query("export-password-error")!;
      expect(mismatch.textContent).toBe("Passphrases do not match.");
      expect(query("export-password-confirm-field")!.contains(mismatch)).toBe(true);
    });

    it("names the secret the export passphrase, as the import does", () => {
      openWith("none");
      chooseEncrypted();
      const labels = [...document.querySelectorAll(".ui-modal label")].map((l) => l.textContent);
      expect(labels).toEqual(
        expect.arrayContaining([
          expect.stringContaining("New export passphrase"),
          expect.stringContaining("Confirm export passphrase"),
        ])
      );
      expect(query("export-warning")?.textContent).toContain("export passphrase");
    });

    it("shows a busy Export button while the export runs", async () => {
      let finish: (json: string) => void = () => {};
      mockedExport.mockReturnValueOnce(new Promise<string>((resolve) => (finish = resolve)));
      mockedSave.mockResolvedValueOnce(null);
      openWith("none");

      const submit = query("export-submit") as HTMLButtonElement;
      await act(async () => {
        submit.click();
      });
      expect(submit.getAttribute("aria-busy")).toBe("true");
      expect(submit.textContent).toContain("Exporting…");
      expect(submit.disabled).toBe(true);

      await act(async () => {
        finish("{}");
      });
      expect(submit.getAttribute("aria-busy")).toBeNull();
      expect(submit.textContent).toContain("Export");
      expect(submit.textContent).not.toContain("Exporting…");
    });

    it("sends no master password in OS-keychain mode", async () => {
      mockedExport.mockResolvedValueOnce("{}");
      mockedSave.mockResolvedValueOnce("/tmp/out.json");
      mockedWrite.mockResolvedValueOnce(undefined);
      openWith("os_keychain");
      chooseEncrypted();
      setInput("export-password", "export-passphrase");
      setInput("export-confirm-password", "export-passphrase");

      await act(async () => {
        (query("export-submit") as HTMLButtonElement).click();
      });

      expect(mockedExport).toHaveBeenCalledWith("export-passphrase", null, null);
    });
  });
});
