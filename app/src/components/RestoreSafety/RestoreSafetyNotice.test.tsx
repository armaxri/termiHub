import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "main" }),
}));
vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    getRestoreSafetyNotice: vi.fn(),
    dismissRestoreSafetyNotice: vi.fn(),
    deleteRestoreSafetyCopy: vi.fn(),
    undoBackupRestore: vi.fn(),
    restartAfterBackupRestore: vi.fn(),
    // Every window agrees to the restart unless a test says otherwise (#8569).
    requestRestartConsent: vi.fn(() => Promise.resolve(true)),
  };
});

import {
  deleteRestoreSafetyCopy,
  dismissRestoreSafetyNotice,
  getRestoreSafetyNotice,
  restartAfterBackupRestore,
  requestRestartConsent,
  undoBackupRestore,
} from "@/services/api";
import type { RestoreSafetyNotice } from "@/types/backup";
import { useAppStore } from "@/store/appStore";
import { checkA11y } from "@/test/axe";
import { cycleLandmarkFocus } from "@/services/landmarkFocus";
import { RestoreSafetyNoticeHost } from "./RestoreSafetyNoticeHost";
import {
  DELETE_CONFIRM_TEXT,
  noticeText,
  partsText,
  undoConfirmText,
  undoUntilText,
} from "./RestoreSafetyNotice";
import { formatCalendarDate } from "@/utils/formatters";
import { UNDO_RESTORE_CONFIRM, UNDO_RESTORE_TITLE } from "./UndoRestoreConfirm";

const RESTORED: RestoreSafetyNotice = {
  kind: "restored",
  record: {
    id: "6f1c9d2e-0000-4000-8000-000000006811",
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

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(<RestoreSafetyNoticeHost />);
  });
}

function query(id: string): HTMLElement | null {
  // The delete confirm is a modal portalled to the body.
  return document.body.querySelector(`[data-testid="${id}"]`);
}

async function click(id: string) {
  await act(async () => {
    query(id)!.click();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ unlockDialogOpen: false, recoveryDialogOpen: false });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("restore safety notice texts", () => {
  it("names the parts in a sentence", () => {
    expect(partsText(["Macros"])).toBe("macros");
    expect(partsText(["Connections", "Settings", "Plugins"])).toBe(
      "connections, settings and plugins"
    );
  });

  it("says the restore result and the undo deadline, nothing more (#8043)", () => {
    const until = formatCalendarDate("2027-01-06T12:00:00Z");
    expect(noticeText(RESTORED)).toBe(
      `Restored connections and settings from old-laptop.json. You can undo this until ${until}.`
    );
    expect(undoUntilText({ ...RESTORED, expiresAt: "" })).toBe("You can undo this.");
    // No safety-copy explanation, no settings path, no button explained in prose.
    expect(noticeText(RESTORED)).not.toMatch(/safety copy|Settings|Keep|closes this notice/);
    expect(noticeText({ ...RESTORED, kind: "undone" })).toMatch(/was undone/);
    expect(undoConfirmText(RESTORED)).toMatch(/credentials included.*restarts termiHub/);
  });

  it("names the safety copy one way when deleting it (Settings ▸ Backup & restore)", () => {
    expect(DELETE_CONFIRM_TEXT).toMatch(/deletes the safety copy of your previous setup/);
    expect(DELETE_CONFIRM_TEXT).toMatch(/no longer undo this restore/);
    expect(DELETE_CONFIRM_TEXT).not.toMatch(/\bfile\b|Your previous setup|\bthe copy\b/);
  });
});

describe("RestoreSafetyNoticeHost", () => {
  it("shows nothing when there is no notice", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(null);
    await render();
    expect(query("restore-safety-notice")).toBeNull();
  });

  it("waits for the unlock and recovery dialogs", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    useAppStore.setState({ unlockDialogOpen: true });
    await render();
    expect(query("restore-safety-notice")).toBeNull();
  });

  it("undoes the restore after a confirmation and restarts", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    vi.mocked(undoBackupRestore).mockResolvedValue({
      sections: [],
      credentials: null,
      switchedOff: [],
      restartRequired: true,
      safetyCopy: null,
    });
    await render();
    expect(query("restore-safety-message")?.textContent).toMatch(/old-laptop\.json/);
    await click("restore-safety-undo");
    expect(undoBackupRestore).not.toHaveBeenCalled();
    expect(query("undo-restore-dialog")?.textContent).toContain(undoConfirmText(RESTORED));
    // The notice keeps its sentence; the question is in the shared confirm (#8049).
    expect(query("restore-safety-message")?.textContent).toBe(noticeText(RESTORED));
    await click("undo-restore-confirm");
    expect(undoBackupRestore).toHaveBeenCalledTimes(1);
    expect(restartAfterBackupRestore).toHaveBeenCalledTimes(1);
  });

  it("asks through the shared undo-restore confirm, Settings' question (#8049)", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    await click("restore-safety-undo");
    const dialog = query("undo-restore-dialog")!;
    expect(dialog.textContent).toContain(UNDO_RESTORE_TITLE);
    const labels = Array.from(dialog.querySelectorAll("button.ui-btn"), (b) =>
      b.textContent?.trim()
    );
    expect(labels).toEqual(["Cancel", UNDO_RESTORE_CONFIRM]);
    expect(query("undo-restore-confirm")!.className).toContain("ui-btn--primary");
  });

  it("cancelling the undo keeps the notice as it was", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    await click("restore-safety-undo");
    await click("undo-restore-cancel");
    expect(undoBackupRestore).not.toHaveBeenCalled();
    expect(query("undo-restore-dialog")).toBeNull();
    expect(query("restore-safety-undo")).not.toBeNull();
  });

  it("asks every window before the undo, and a cancel there undoes nothing (#8569)", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    vi.mocked(requestRestartConsent).mockResolvedValueOnce(false);
    await render();
    await click("restore-safety-undo");
    await click("undo-restore-confirm");
    expect(requestRestartConsent).toHaveBeenCalledWith("undoRestoreAndRestart");
    expect(undoBackupRestore).not.toHaveBeenCalled();
    expect(restartAfterBackupRestore).not.toHaveBeenCalled();
    expect(query("restore-safety-undo")).not.toBeNull();
  });

  it("reports the undo in place when no restart is needed", async () => {
    vi.mocked(getRestoreSafetyNotice)
      .mockResolvedValueOnce(RESTORED)
      .mockResolvedValueOnce({ ...RESTORED, kind: "undone" });
    vi.mocked(undoBackupRestore).mockResolvedValue({
      sections: [],
      credentials: null,
      switchedOff: [],
      restartRequired: false,
      safetyCopy: null,
    });
    await render();
    await click("restore-safety-undo");
    await click("undo-restore-confirm");
    expect(undoBackupRestore).toHaveBeenCalledTimes(1);
    expect(restartAfterBackupRestore).not.toHaveBeenCalled();
    expect(query("restore-safety-message")?.textContent).toMatch(/old-laptop\.json was undone/);
    expect(query("restore-safety-close")).not.toBeNull();
    expect(query("undo-restore-dialog")).toBeNull();
  });

  it("shows an undo failure in place", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    vi.mocked(undoBackupRestore).mockRejectedValue({
      kind: "storeLocked",
      message: "Unlock the credential store before importing into it.",
    });
    await render();
    await click("restore-safety-undo");
    await click("undo-restore-confirm");
    expect(query("restore-safety-error")?.textContent).toMatch(/Unlock the credential store/);
    // A failure line through InlineStatus, with the failure glyph (#8577).
    expect(query("restore-safety-error")?.getAttribute("data-kind")).toBe("error");
    expect(query("restore-safety-error")?.getAttribute("role")).toBe("alert");
    expect(
      query("restore-safety-error")
        ?.querySelector("svg.ui-inline-status__icon")
        ?.getAttribute("class")
    ).toContain("octagon");
    expect(restartAfterBackupRestore).not.toHaveBeenCalled();
    // The question closes; the notice stays with its Undo restore for a retry.
    expect(query("undo-restore-dialog")).toBeNull();
    expect(query("restore-safety-undo")).not.toBeNull();
  });

  it("is one sentence and two actions: Keep and the primary Undo restore (#8043)", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    const notice = query("restore-safety-notice")!;
    const labels = Array.from(notice.querySelectorAll("button"), (b) => b.textContent?.trim());
    expect(labels).toEqual(["Keep", "Undo restore"]);
    expect(query("restore-safety-undo")!.className).toContain("ui-btn--primary");
    expect(notice.querySelectorAll(".ui-btn--primary")).toHaveLength(1);
    // Only the title and the one message: no line explaining a button.
    expect(Array.from(notice.querySelectorAll("p"), (p) => p.dataset.testid)).toEqual([
      "restore-safety-message",
    ]);
    expect(notice.textContent).not.toMatch(/closes this notice|Show safety copy|Delete/);
    // Show / Delete safety copy live on Settings ▸ Backup & restore (KeptSafetyCopy).
    expect(query("restore-safety-show-file")).toBeNull();
    expect(query("restore-safety-delete")).toBeNull();
  });

  it("marks a finished restore with the success glyph, like other completed actions (#8577)", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    const icon = query("restore-safety-icon");
    expect(icon?.getAttribute("class")).toContain("restore-safety__icon");
    expect(icon?.getAttribute("class")).toMatch(/circle-check|check-circle/);
    expect(icon?.getAttribute("class")).not.toContain("history");
  });

  it("dismisses on Keep, keeping the safety copy", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    await click("restore-safety-keep");
    expect(dismissRestoreSafetyNotice).toHaveBeenCalledTimes(1);
    expect(deleteRestoreSafetyCopy).not.toHaveBeenCalled();
    expect(undoBackupRestore).not.toHaveBeenCalled();
    expect(query("restore-safety-notice")).toBeNull();
  });

  it("shows a failed Keep in place and keeps the notice", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    vi.mocked(dismissRestoreSafetyNotice).mockRejectedValue(new Error("disk is read-only"));
    await render();
    await click("restore-safety-keep");
    expect(query("restore-safety-error")?.textContent).toMatch(/disk is read-only/);
    expect(query("restore-safety-undo")).not.toBeNull();
  });

  it("reports a finished undo with a single Close", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue({ ...RESTORED, kind: "undone" });
    await render();
    expect(query("restore-safety-undo")).toBeNull();
    await click("restore-safety-close");
    expect(dismissRestoreSafetyNotice).toHaveBeenCalledTimes(1);
  });
});

describe("restore safety notice accessibility (#7172)", () => {
  it("is a named region whose sentence is a polite status", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    const notice = query("restore-safety-notice")!;
    expect(notice.getAttribute("role")).toBe("region");
    expect(document.getElementById(notice.getAttribute("aria-labelledby")!)?.textContent).toBe(
      "Backup restored"
    );
    // The buttons are not part of the live region.
    const status = notice.querySelector("[role='status']")!;
    expect(status).toBe(query("restore-safety-message"));
    expect(status.querySelector("button")).toBeNull();
  });

  it("has no axe violations", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    expect(await checkA11y(query("restore-safety-notice")!)).toHaveNoViolations();
  });

  it("is reached with F6 from the terminal area", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    const main = document.createElement("main");
    main.className = "terminal-view";
    main.innerHTML = `<button id="terminal-toolbar">Broadcast</button>`;
    document.body.prepend(main);
    try {
      await render();
      document.getElementById("terminal-toolbar")!.focus();
      expect(cycleLandmarkFocus(1)).toBe("restore-notice");
      // F6 lands on the notice's primary action (undo-1, #7524).
      expect(document.activeElement).toBe(query("restore-safety-undo"));
    } finally {
      main.remove();
    }
  });
});
