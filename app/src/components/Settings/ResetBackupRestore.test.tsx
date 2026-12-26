import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { ResetBackupRestore, resetRestoreSummary } from "./ResetBackupRestore";
import type { VaultImportPreview } from "@/types/credential";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    listCredentialResetBackups: vi.fn(),
    previewCredentialResetRestore: vi.fn(),
    restoreCredentialResetBackup: vi.fn(),
  };
});

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return { ...actual, toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } };
});

import {
  listCredentialResetBackups,
  previewCredentialResetRestore,
  restoreCredentialResetBackup,
} from "@/services/api";

const mockedList = vi.mocked(listCredentialResetBackups);
const mockedPreview = vi.mocked(previewCredentialResetRestore);
const mockedRestore = vi.mocked(restoreCredentialResetBackup);

const BACKUP = {
  name: "credentials.enc.reset-20261215T101500Z",
  resetAt: "2026-12-15T10:15:00+00:00",
};

const PREVIEW: VaultImportPreview = {
  createdAt: BACKUP.resetAt,
  targetMode: "master_password",
  totalCount: 3,
  newCount: 2,
  unchangedCount: 0,
  conflictCount: 1,
  conflicts: [{ connectionId: "c1", credentialType: "password", ownerName: "Prod DB" }],
  unknownOwnerCount: 0,
};

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function setInputValue(id: string, value: string) {
  const input = q(id) as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function renderRow() {
  await act(async () => {
    root.render(<ResetBackupRestore />);
  });
}

async function openAndPreview(password = "old-password") {
  await renderRow();
  await act(async () => q("reset-backup-restore-btn")!.click());
  setInputValue("reset-restore-password", password);
  await act(async () => q("reset-restore-preview")!.click());
}

describe("ResetBackupRestore (#9017)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    mockedList.mockResolvedValue([BACKUP]);
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unlocked" },
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("is hidden while no file was kept by a reset", async () => {
    mockedList.mockResolvedValue([]);
    await renderRow();
    expect(q("reset-backup-restore")).toBeNull();
  });

  it("shows the restore row while a kept file exists", async () => {
    await renderRow();
    expect(q("reset-backup-restore-btn")?.textContent).toContain(
      "Restore passwords from before the reset"
    );
    expect((q("reset-backup-restore-btn") as HTMLButtonElement).disabled).toBe(false);
  });

  it("asks to set a new master password first when there is none yet", async () => {
    useAppStore.setState({
      credentialStoreStatus: { mode: "master_password", status: "unavailable" },
    });
    await renderRow();
    expect(q("reset-backup-restore-blocked")?.textContent).toContain("Set a new master password");
    expect((q("reset-backup-restore-btn") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says a wrong old password in the one wording and writes nothing", async () => {
    mockedPreview.mockRejectedValueOnce({ kind: "wrongMasterPassword", message: "x" });
    await openAndPreview("not-it");
    expect(mockedPreview).toHaveBeenCalledWith(BACKUP.name, "not-it");
    expect(q("reset-restore-error")?.textContent).toBe("Incorrect master password.");
    expect(mockedRestore).not.toHaveBeenCalled();
  });

  it("previews the merge and keeps passwords saved since the reset by default", async () => {
    mockedPreview.mockResolvedValueOnce(PREVIEW);
    mockedRestore.mockResolvedValueOnce({
      importedCount: 2,
      overwrittenCount: 0,
      skippedCount: 1,
      unchangedCount: 0,
    });
    await openAndPreview();
    expect(q("reset-restore-count-new")?.textContent).toBe("2 missing here");
    expect(q("reset-restore-count-conflicts")?.textContent).toContain("1 was saved again");
    expect(q("reset-restore-preview-panel")?.textContent).toContain("Prod DB");

    await act(async () => q("reset-restore-submit")!.click());
    expect(mockedRestore).toHaveBeenCalledWith(BACKUP.name, "old-password", "skip");
  });

  it("refuses an empty old password without calling the backend", async () => {
    await openAndPreview("");
    expect(q("reset-restore-error")?.textContent).toBe("Enter the old master password.");
    expect(mockedPreview).not.toHaveBeenCalled();
  });

  it("summarises what came back", () => {
    expect(
      resetRestoreSummary({
        importedCount: 2,
        overwrittenCount: 0,
        skippedCount: 1,
        unchangedCount: 0,
      })
    ).toBe("Passwords from before the reset restored: 2 passwords added, 1 newer kept.");
  });
});
