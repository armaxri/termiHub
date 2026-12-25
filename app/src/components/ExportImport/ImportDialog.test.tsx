import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useAppStore } from "@/store/appStore";
import type { ConnectionImportResult } from "@/services/api";
import { ImportDialog, importSummary, presentSummary } from "./ImportDialog";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    failure: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(() => "toast-id"),
    promise: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: toastMock };
});

vi.mock("@/services/api", async (importOriginal) => {
  // Keep the real `isImportError` guard so the dialog classifies rejections the
  // same way it does in production; only the IPC calls are stubbed.
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    previewImport: vi.fn(),
    importConnectionsWithCredentials: vi.fn(),
    readBackupHeader: vi.fn(),
    classifyBackupFile: vi.fn(),
    isImportError: actual.isImportError,
  };
});

import {
  classifyBackupFile,
  importConnectionsWithCredentials,
  previewImport,
  readBackupHeader,
} from "@/services/api";

const mockedPreview = vi.mocked(previewImport);
const mockedImport = vi.mocked(importConnectionsWithCredentials);

/** A preview's already-present fields for a file nothing of which is here yet. */
const NOTHING_PRESENT = { connectionsPresent: 0, presentConnectionNames: [], agentsPresent: 0 };

/** An import result with nothing in it; tests spread what they need over it. */
const EMPTY_RESULT: ConnectionImportResult = {
  connectionsImported: 0,
  connectionsSkipped: 0,
  agentsImported: 0,
  agentsSkipped: 0,
  credentialsImported: 0,
  sharedCredentialsImported: 0,
  warnings: [],
  importedConnectionIds: [],
  createdFolderIds: [],
};

let container: HTMLDivElement;
let root: Root;
const announceSavedImport = vi.fn().mockResolvedValue(undefined);
const loadFromBackend = vi.fn().mockResolvedValue(undefined);

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string) {
  await act(async () => {
    (query(testId) as HTMLButtonElement).click();
  });
}

/** Open the dialog with the given file content and let the preview effect settle. */
async function open(content: string) {
  useAppStore.setState({
    importDialogOpen: true,
    importFileContent: content,
    loadFromBackend,
    announceSavedImport,
  });
  await act(async () => {
    root.render(<ImportDialog />);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** Open the dialog on a file the preview cannot read. */
async function openUnreadable(kind: "backup" | "vaultExport" | null) {
  mockedPreview.mockRejectedValueOnce("Failed to parse import data: missing field `children`");
  if (kind === "backup") {
    vi.mocked(readBackupHeader).mockResolvedValueOnce({} as never);
  } else {
    vi.mocked(readBackupHeader).mockRejectedValueOnce({ kind: "invalidFile", message: "no" });
    vi.mocked(classifyBackupFile).mockResolvedValueOnce(kind);
  }
  await open("{}");
}

describe("ImportDialog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("does not render when closed", () => {
    act(() => root.render(<ImportDialog />));
    expect(document.querySelector(".ui-modal")).toBeNull();
  });

  it("renders through the Modal primitive with a preview", async () => {
    mockedPreview.mockResolvedValueOnce({
      connectionCount: 2,
      folderCount: 0,
      agentCount: 0,
      hasEncryptedCredentials: false,
      ...NOTHING_PRESENT,
    });

    await open("{}");

    expect(document.querySelector(".ui-modal")).not.toBeNull();
    expect(query("import-submit")).not.toBeNull();
  });

  it("names the dialog and its preview line for the system tests (#5518)", async () => {
    mockedPreview.mockResolvedValueOnce({
      connectionCount: 2,
      folderCount: 1,
      agentCount: 0,
      hasEncryptedCredentials: false,
      ...NOTHING_PRESENT,
    });

    await open("{}");

    expect(query("import-dialog")).not.toBeNull();
    expect(query("import-dialog-preview")?.textContent).toBe("Found 2 connections, 1 folder");
    expect(query("import-dialog-present")).toBeNull();
  });

  it("says before the import which connections are already here (#8700)", async () => {
    mockedPreview.mockResolvedValueOnce({
      connectionCount: 5,
      folderCount: 1,
      agentCount: 0,
      hasEncryptedCredentials: false,
      connectionsPresent: 2,
      presentConnectionNames: ["web", "db"],
      agentsPresent: 0,
    });

    await open("{}");

    expect(query("import-dialog-present")?.textContent).toContain(
      "3 new connections · 2 already here (skipped)"
    );
    expect(query("import-dialog-present-names")?.textContent).toBe("Already here: web, db");
  });

  it("closes and raises the result toast with Show and Undo (#8700)", async () => {
    mockedPreview.mockResolvedValueOnce({
      connectionCount: 3,
      folderCount: 1,
      agentCount: 0,
      hasEncryptedCredentials: false,
      ...NOTHING_PRESENT,
    });
    mockedImport.mockResolvedValueOnce({
      ...EMPTY_RESULT,
      connectionsImported: 2,
      connectionsSkipped: 1,
      sharedCredentialsImported: 1,
      warnings: ["Shared credential “Bastion” was imported as “Bastion (imported)”."],
      importedConnectionIds: ["Work/a", "Work/b"],
      createdFolderIds: ["Work"],
    });

    await open("{}");
    await click("import-submit");

    expect(mockedImport).toHaveBeenCalledWith("{}", null);
    expect(useAppStore.getState().importDialogOpen).toBe(false);
    expect(announceSavedImport).toHaveBeenCalledTimes(1);
    const saved = announceSavedImport.mock.calls[0][0];
    expect(saved.connectionIds).toEqual(["Work/a", "Work/b"]);
    expect(saved.createdFolderIds).toEqual(["Work"]);
    expect(saved.notes).toEqual([
      "Shared credential “Bastion” was imported as “Bastion (imported)”.",
    ]);
    expect(saved.message("Work")).toBe(
      "Imported 2 connections into Work, 1 shared credential, skipped 1 that already exists"
    );
  });

  it("explains an import that added nothing, in a toast after closing (#8700)", async () => {
    mockedPreview.mockResolvedValueOnce({
      connectionCount: 2,
      folderCount: 0,
      agentCount: 0,
      hasEncryptedCredentials: false,
      connectionsPresent: 2,
      presentConnectionNames: ["a", "b"],
      agentsPresent: 0,
    });
    mockedImport.mockResolvedValueOnce({ ...EMPTY_RESULT, connectionsSkipped: 2 });

    await open("{}");
    await click("import-submit");

    expect(useAppStore.getState().importDialogOpen).toBe(false);
    expect(announceSavedImport).not.toHaveBeenCalled();
    expect(loadFromBackend).toHaveBeenCalled();
    expect(toastMock.info).toHaveBeenCalledWith(
      "Nothing imported — all 2 connections already exist",
      expect.objectContaining({ testId: "import-dialog-result" })
    );
  });

  it("keeps Cancel and offers another file when the file is not an export (#8700)", async () => {
    await openUnreadable(null);

    expect(query("import-dialog-error")?.textContent).toContain(
      "This isn't a termiHub connections export."
    );
    expect(document.body.textContent).not.toContain("missing field");
    const buttons = [...document.querySelectorAll(".ui-modal button")].map((b) => b.textContent);
    expect(buttons).toEqual(expect.arrayContaining(["Cancel", "Choose another file…"]));

    vi.mocked(openFileDialog).mockResolvedValueOnce("/tmp/other.json");
    vi.mocked(readTextFile).mockResolvedValueOnce('{"version":"2","children":[]}');
    mockedPreview.mockResolvedValueOnce({
      connectionCount: 0,
      folderCount: 0,
      agentCount: 0,
      hasEncryptedCredentials: false,
      ...NOTHING_PRESENT,
    });
    await click("import-dialog-choose-another");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(useAppStore.getState().importFileContent).toBe('{"version":"2","children":[]}');
    expect(query("import-dialog-error")).toBeNull();
    expect(query("import-dialog-preview")).not.toBeNull();
  });

  it("Cancel closes the dialog from the error state (#8700)", async () => {
    await openUnreadable(null);
    const cancel = [...document.querySelectorAll<HTMLButtonElement>(".ui-modal button")].find(
      (b) => b.textContent === "Cancel"
    );
    await act(async () => {
      cancel!.click();
    });
    expect(useAppStore.getState().importDialogOpen).toBe(false);
  });

  it("offers Restore backup for a full backup file (#8700)", async () => {
    await openUnreadable("backup");

    expect(query("import-dialog-error")?.textContent).toContain(
      "This is a termiHub backup, not a connections export."
    );
    await click("import-dialog-restore-backup");

    expect(useAppStore.getState().importDialogOpen).toBe(false);
    expect(query("backup-restore-title")).not.toBeNull();
  });

  it("carries the picked backup into Restore backup, named and read (#8746)", async () => {
    mockedPreview.mockRejectedValueOnce("Failed to parse import data: missing field `children`");
    // The import's own check, then the restore dialog reading the same file.
    vi.mocked(readBackupHeader)
      .mockResolvedValueOnce({} as never)
      .mockResolvedValueOnce({
        createdAt: "2026-12-01T10:00:00Z",
        appVersion: "0.1.0",
        encrypted: true,
        needsPassphrase: true,
      } as never);
    useAppStore.setState({ importFileName: "termihub-backup.json" });
    await open('{"backup":true}');

    await click("import-dialog-restore-backup");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(readBackupHeader).toHaveBeenLastCalledWith('{"backup":true}');
    expect(query("backup-restore-file-name")?.textContent).toBe("termihub-backup.json");
    expect(query("backup-restore-header")?.textContent).toContain("encrypted");
    expect(query("backup-restore-passphrase")).not.toBeNull();
    expect((query("backup-restore-preview") as HTMLButtonElement).disabled).toBe(false);
  });

  it("offers Restore passwords for an older password export (#8700)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "keychain", status: "unlocked" } as never,
    });
    await openUnreadable("vaultExport");

    expect(query("import-dialog-error")?.textContent).toContain(
      "This is a password export from an older termiHub"
    );
    expect(query("backup-restore-wrong-file-passwords")).not.toBeNull();
  });

  it("carries the picked older export into Restore passwords (#8746)", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "keychain", status: "unlocked" } as never,
      importFileName: "old-passwords.json",
    });
    await openUnreadable("vaultExport");

    await click("backup-restore-wrong-file-passwords");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(useAppStore.getState().importDialogOpen).toBe(false);
    expect(query("vault-import-title")).not.toBeNull();
    expect(document.body.textContent).toContain("old-passwords.json");
  });

  it("shows the wrong-password affordance on a wrongPassword error code", async () => {
    mockedPreview.mockResolvedValueOnce({
      connectionCount: 1,
      folderCount: 0,
      agentCount: 0,
      hasEncryptedCredentials: true,
      ...NOTHING_PRESENT,
    });
    // The backend rejects with a structured error carrying a stable `kind`,
    // NOT an English message the dialog must parse. The message it
    // does carry is deliberately non-English here to prove the dialog never
    // reads it for classification.
    mockedImport.mockRejectedValueOnce({
      kind: "wrongPassword",
      message: "Entschlüsselung fehlgeschlagen",
    });

    await open("{}");

    const passwordInput = query("import-password") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(passwordInput, "nope");
      passwordInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const submit = query("import-with-credentials") as HTMLButtonElement;
    await act(async () => {
      submit.click();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(document.body.textContent).toContain("Wrong export passphrase. Please try again.");
    expect(document.body.textContent).not.toContain("Entschlüsselung fehlgeschlagen");
  });

  // #8646: the same name as the export dialog's "New export passphrase".
  it("asks for the export passphrase by the export's name for it", async () => {
    mockedPreview.mockResolvedValueOnce({
      connectionCount: 1,
      folderCount: 0,
      agentCount: 0,
      hasEncryptedCredentials: true,
      ...NOTHING_PRESENT,
    });

    await open("{}");

    const labels = [...document.querySelectorAll(".ui-modal label")].map((l) => l.textContent);
    expect(labels).toEqual(expect.arrayContaining([expect.stringContaining("Export passphrase")]));
    expect(document.body.textContent).toContain("Enter the export passphrase to import them.");
    expect(document.body.textContent).not.toContain("Export password");
  });

  it("shows the backend message on a non-password (other) error code", async () => {
    mockedPreview.mockResolvedValueOnce({
      connectionCount: 1,
      folderCount: 0,
      agentCount: 0,
      hasEncryptedCredentials: false,
      ...NOTHING_PRESENT,
    });
    mockedImport.mockRejectedValueOnce({
      kind: "other",
      message: "Failed to parse import data",
    });

    await open("{}");

    const submit = query("import-submit") as HTMLButtonElement;
    await act(async () => {
      submit.click();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(document.body.textContent).toContain("Failed to parse import data");
    expect(document.body.textContent).not.toContain("Wrong export passphrase. Please try again.");
  });
});

describe("importSummary", () => {
  const base = {
    connectionsImported: 0,
    connectionsSkipped: 0,
    agentsImported: 0,
    agentsSkipped: 0,
    credentialsImported: 0,
    sharedCredentialsImported: 0,
    warnings: [],
    importedConnectionIds: [],
    createdFolderIds: [],
  };

  it("reports added connections and credentials", () => {
    expect(importSummary({ ...base, connectionsImported: 1, credentialsImported: 1 })).toBe(
      "Imported 1 connection and 1 credential"
    );
  });

  it("reports skipped connections separately from added ones (#4210)", () => {
    expect(importSummary({ ...base, connectionsImported: 2, connectionsSkipped: 4 })).toBe(
      "Imported 2 connections, skipped 4 that already exist"
    );
    expect(importSummary({ ...base, connectionsImported: 3, connectionsSkipped: 1 })).toBe(
      "Imported 3 connections, skipped 1 that already exists"
    );
  });

  it("says nothing was imported when every connection already exists (#4210)", () => {
    expect(importSummary({ ...base, connectionsSkipped: 6 })).toBe(
      "Nothing imported — all 6 connections already exist"
    );
    expect(importSummary({ ...base, connectionsSkipped: 1 })).toBe(
      "Nothing imported — the connection already exists"
    );
  });

  it("still reports shared credentials when every connection was skipped", () => {
    expect(importSummary({ ...base, connectionsSkipped: 2, sharedCredentialsImported: 1 })).toBe(
      "Imported 1 shared credential, skipped 2 connections that already exist"
    );
  });

  it("reports an empty file", () => {
    expect(importSummary(base)).toBe(
      "Nothing imported — the file contains no connections or agents"
    );
  });

  it("lists shared credentials alongside added connections", () => {
    expect(
      importSummary({
        ...base,
        connectionsImported: 2,
        connectionsSkipped: 1,
        credentialsImported: 2,
        sharedCredentialsImported: 1,
      })
    ).toBe(
      "Imported 2 connections and 2 credentials, 1 shared credential, skipped 1 that already exists"
    );
  });

  it("reports a file with only agents instead of 'Nothing imported' (#4380)", () => {
    expect(importSummary({ ...base, agentsImported: 3 })).toBe("Imported 3 agents");
    expect(importSummary({ ...base, agentsImported: 1, credentialsImported: 1 })).toBe(
      "Imported 1 agent and 1 credential"
    );
  });

  it("reports added agents alongside skipped connections (#4380)", () => {
    expect(importSummary({ ...base, connectionsSkipped: 2, agentsImported: 1 })).toBe(
      "Imported 1 agent, skipped 2 connections that already exist"
    );
  });

  it("names every skipped kind once agents are involved (#4380)", () => {
    expect(
      importSummary({ ...base, connectionsImported: 2, connectionsSkipped: 1, agentsSkipped: 1 })
    ).toBe("Imported 2 connections, skipped 1 connection and 1 agent that already exist");
    expect(importSummary({ ...base, connectionsImported: 1, agentsImported: 2 })).toBe(
      "Imported 1 connection, 2 agents"
    );
  });

  it("says nothing was imported when every agent already exists (#4380)", () => {
    expect(importSummary({ ...base, agentsSkipped: 1 })).toBe(
      "Nothing imported — the agent already exists"
    );
    expect(importSummary({ ...base, agentsSkipped: 3 })).toBe(
      "Nothing imported — all 3 agents already exist"
    );
    expect(importSummary({ ...base, connectionsSkipped: 2, agentsSkipped: 1 })).toBe(
      "Nothing imported — 2 connections and 1 agent already exist"
    );
  });

  it("says where the connections went when told (#8700)", () => {
    expect(
      importSummary({ ...base, connectionsImported: 2, credentialsImported: 1 }, "Work / Lab")
    ).toBe("Imported 2 connections and 1 credential into Work / Lab");
    expect(importSummary({ ...base, agentsImported: 1 }, "Work")).toBe("Imported 1 agent");
  });
});

describe("presentSummary (#8700)", () => {
  const preview = {
    connectionCount: 4,
    folderCount: 0,
    agentCount: 2,
    hasEncryptedCredentials: false,
    connectionsPresent: 0,
    presentConnectionNames: [],
    agentsPresent: 0,
  };

  it("says nothing when nothing in the file is here yet", () => {
    expect(presentSummary(preview)).toBeNull();
  });

  it("counts new and present connections and agents", () => {
    expect(presentSummary({ ...preview, connectionsPresent: 1 })).toBe(
      "3 new connections · 1 already here (skipped)"
    );
    expect(presentSummary({ ...preview, connectionsPresent: 3, agentsPresent: 1 })).toBe(
      "1 new connection · 3 already here (skipped); 1 new agent · 1 already here (skipped)"
    );
  });
});
