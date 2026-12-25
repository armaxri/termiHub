import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    getKeptRestoreSafetyCopy: vi.fn(),
    deleteRestoreSafetyCopy: vi.fn(),
    undoBackupRestore: vi.fn(),
    restartAfterBackupRestore: vi.fn(),
    // Every window agrees to the restart unless a test says otherwise (#8569).
    requestRestartConsent: vi.fn(() => Promise.resolve(true)),
    localOpenFolder: vi.fn(),
  };
});

import {
  deleteRestoreSafetyCopy,
  getKeptRestoreSafetyCopy,
  localOpenFolder,
  restartAfterBackupRestore,
  undoBackupRestore,
} from "@/services/api";
import type { RestoreSafetyNotice } from "@/types/backup";
import { checkA11y } from "@/test/axe";
import { formatCalendarDate } from "@/utils/formatters";
import { DELETE_CONFIRM_TEXT, undoConfirmText } from "../RestoreSafety/RestoreSafetyNotice";
import { UNDO_RESTORE_CONFIRM, UNDO_RESTORE_TITLE } from "../RestoreSafety/UndoRestoreConfirm";
import { KeptSafetyCopy, keptSafetyCopyText } from "./KeptSafetyCopy";

const KEPT: RestoreSafetyNotice = {
  kind: "restored",
  record: {
    id: "6f1c9d2e-0000-4000-8000-000000007895",
    fileName: "termihub-before-restore-2026-12-07-120000-6f1c9d2e.json",
    createdAt: "2026-12-07T12:00:00Z",
    source: "old-laptop.json",
    sections: ["Connections", "Settings"],
    credentials: true,
  },
  folder: "/cfg/restore-safety",
  path: "/cfg/restore-safety/termihub-before-restore-2026-12-07-120000-6f1c9d2e.json",
  expiresAt: "2027-01-06T12:00:00Z",
};

const UNDO_RESULT = {
  sections: [],
  credentials: null,
  switchedOff: [],
  restartRequired: true,
  safetyCopy: null,
};

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(<KeptSafetyCopy />);
  });
}

function query(id: string): HTMLElement | null {
  // The confirmations are modals portalled to the body.
  return document.body.querySelector(`[data-testid="${id}"]`);
}

async function click(id: string) {
  const el = query(id);
  expect(el, id).not.toBeNull();
  await act(async () => {
    el!.click();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("keptSafetyCopyText", () => {
  it("names the restored backup, when the copy was saved and until when it is kept", () => {
    expect(keptSafetyCopyText(KEPT)).toBe(
      `From before restoring old-laptop.json on ${formatCalendarDate(
        KEPT.record.createdAt
      )} · kept until ${formatCalendarDate(KEPT.expiresAt)}`
    );
  });

  it("leaves out dates it cannot read", () => {
    const text = keptSafetyCopyText({
      ...KEPT,
      expiresAt: "",
      record: { ...KEPT.record, createdAt: "garbage" },
    });
    expect(text).toBe("From before restoring old-laptop.json");
  });
});

describe("KeptSafetyCopy", () => {
  it("shows nothing without a kept safety copy", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockResolvedValue(null);
    await render();
    expect(query("backup-kept-safety-copy")).toBeNull();
  });

  it("shows nothing when reading the copy fails", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockRejectedValue(new Error("boom"));
    await render();
    expect(query("backup-kept-safety-copy")).toBeNull();
  });

  it("lists the kept copy after its notice was closed, accessibly", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockResolvedValue(KEPT);
    await render();
    expect(query("backup-kept-safety-copy-text")?.textContent).toBe(keptSafetyCopyText(KEPT));
    expect(query("backup-kept-safety-copy-undo")?.textContent).toBe("Undo that restore…");
    expect(await checkA11y(container)).toHaveNoViolations();
  });

  it("is the shared settings row, with Delete as a link (#8704)", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockResolvedValue(KEPT);
    await render();
    const row = query("backup-kept-safety-copy")!;
    expect(row.querySelector(".settings-form__field--actions")).not.toBeNull();
    expect(row.querySelector(".settings-form__label")?.textContent).toContain("Safety copy");
    const actions = row.querySelector(".settings-form__field-actions")!;
    expect(actions.contains(query("backup-kept-safety-copy-undo"))).toBe(true);
    expect(actions.contains(query("backup-kept-safety-copy-show"))).toBe(true);
    const del = query("backup-kept-safety-copy-delete")!;
    expect(actions.contains(del)).toBe(true);
    expect(del.className).toContain("ui-btn--link");
    expect(del.className).not.toContain("danger");
  });

  it("undoes the restore after the same confirmation as the notice, then restarts", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockResolvedValue(KEPT);
    vi.mocked(undoBackupRestore).mockResolvedValue(UNDO_RESULT);
    await render();
    await click("backup-kept-safety-copy-undo");
    expect(undoBackupRestore).not.toHaveBeenCalled();
    expect(query("undo-restore-dialog")?.textContent).toContain(undoConfirmText(KEPT));
    await click("undo-restore-confirm");
    expect(undoBackupRestore).toHaveBeenCalledTimes(1);
    expect(restartAfterBackupRestore).toHaveBeenCalledTimes(1);
  });

  it("asks through the shared undo-restore confirm, the notice's question (#8049)", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockResolvedValue(KEPT);
    await render();
    await click("backup-kept-safety-copy-undo");
    const dialog = query("undo-restore-dialog")!;
    expect(dialog.textContent).toContain(UNDO_RESTORE_TITLE);
    expect(UNDO_RESTORE_TITLE).toBe("Undo restore?");
    const labels = Array.from(dialog.querySelectorAll("button.ui-btn"), (b) =>
      b.textContent?.trim()
    );
    expect(labels).toEqual(["Cancel", UNDO_RESTORE_CONFIRM]);
    expect(query("undo-restore-confirm")!.className).toContain("ui-btn--primary");
  });

  it("cancelling the undo changes nothing", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockResolvedValue(KEPT);
    await render();
    await click("backup-kept-safety-copy-undo");
    await click("undo-restore-cancel");
    expect(undoBackupRestore).not.toHaveBeenCalled();
    expect(query("undo-restore-dialog")).toBeNull();
    expect(query("backup-kept-safety-copy")).not.toBeNull();
  });

  it("shows a failed undo in place and keeps the row", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockResolvedValue(KEPT);
    vi.mocked(undoBackupRestore).mockRejectedValue({
      kind: "other",
      message: "The key of the safety copy is missing.",
    });
    await render();
    await click("backup-kept-safety-copy-undo");
    await click("undo-restore-confirm");
    expect(restartAfterBackupRestore).not.toHaveBeenCalled();
    expect(query("backup-kept-error")?.textContent).toMatch(/safety copy/);
    // A failure line through InlineStatus, with the failure glyph (#8577).
    expect(query("backup-kept-error")?.getAttribute("data-kind")).toBe("error");
    expect(query("backup-kept-error")?.getAttribute("role")).toBe("alert");
    expect(
      query("backup-kept-error")?.querySelector("svg.ui-inline-status__icon")?.getAttribute("class")
    ).toContain("octagon");
    expect(query("backup-kept-safety-copy")).not.toBeNull();
  });

  it("opens the folder that holds the copy", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockResolvedValue(KEPT);
    await render();
    await click("backup-kept-safety-copy-show");
    expect(localOpenFolder).toHaveBeenCalledWith("/cfg/restore-safety");
  });

  it("deletes the copy after a confirmation and drops the row", async () => {
    vi.mocked(getKeptRestoreSafetyCopy).mockResolvedValue(KEPT);
    vi.mocked(deleteRestoreSafetyCopy).mockResolvedValue();
    await render();
    await click("backup-kept-safety-copy-delete");
    expect(deleteRestoreSafetyCopy).not.toHaveBeenCalled();
    expect(query("backup-kept-delete-dialog")?.textContent).toContain(DELETE_CONFIRM_TEXT);
    await click("backup-kept-delete-confirm");
    expect(deleteRestoreSafetyCopy).toHaveBeenCalledTimes(1);
    expect(query("backup-kept-safety-copy")).toBeNull();
  });
});
