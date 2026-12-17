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
    localOpenFolder: vi.fn(),
  };
});

import {
  deleteRestoreSafetyCopy,
  dismissRestoreSafetyNotice,
  getRestoreSafetyNotice,
  localOpenFolder,
  restartAfterBackupRestore,
  undoBackupRestore,
} from "@/services/api";
import type { RestoreSafetyNotice } from "@/types/backup";
import { useAppStore } from "@/store/appStore";
import { checkA11y } from "@/test/axe";
import { cycleLandmarkFocus } from "@/services/landmarkFocus";
import { RestoreSafetyNoticeHost } from "./RestoreSafetyNoticeHost";
import {
  DELETE_CONFIRM_TEXT,
  KEEP_HINT,
  noticeText,
  partsText,
  undoConfirmText,
  undoLaterText,
} from "./RestoreSafetyNotice";
import { formatCalendarDate } from "@/utils/formatters";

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

  it("says what was restored, from where, and that it can be undone", () => {
    expect(noticeText(RESTORED)).toBe(
      `Restored connections and settings from old-laptop.json. A safety copy of your previous setup was saved, so you can undo this restore. You can also undo it later under Settings ▸ Backup & restore until ${formatCalendarDate("2027-01-06T12:00:00Z")}.`
    );
    expect(noticeText(RESTORED)).not.toMatch(/only offered here/);
    expect(undoLaterText({ ...RESTORED, expiresAt: "" })).toBe(
      "You can also undo it later under Settings ▸ Backup & restore."
    );
    expect(noticeText({ ...RESTORED, kind: "undone" })).toMatch(/was undone/);
    expect(undoConfirmText(RESTORED)).toMatch(/credentials included.*restarts termiHub/);
  });

  it("names the safety copy one way and says what keeping and deleting it mean", () => {
    expect(KEEP_HINT).toMatch(/keeps the safety copy until the next restore or for 30 days/);
    expect(DELETE_CONFIRM_TEXT).toMatch(/deletes the safety copy of your previous setup/);
    expect(DELETE_CONFIRM_TEXT).toMatch(/no longer undo this restore/);
    for (const text of [noticeText(RESTORED), KEEP_HINT, DELETE_CONFIRM_TEXT]) {
      expect(text).toMatch(/safety copy/);
      expect(text).not.toMatch(/\bfile\b|Your previous setup|\bthe copy\b/);
    }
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
    expect(query("restore-safety-message")?.textContent).toMatch(/restarts termiHub/);
    await click("restore-safety-undo-confirm");
    expect(undoBackupRestore).toHaveBeenCalledTimes(1);
    expect(restartAfterBackupRestore).toHaveBeenCalledTimes(1);
  });

  it("shows an undo failure in place", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    vi.mocked(undoBackupRestore).mockRejectedValue({
      kind: "storeLocked",
      message: "Unlock the credential store before importing into it.",
    });
    await render();
    await click("restore-safety-undo");
    await click("restore-safety-undo-confirm");
    expect(query("restore-safety-error")?.textContent).toMatch(/Unlock the credential store/);
    expect(restartAfterBackupRestore).not.toHaveBeenCalled();
  });

  it("labels every action with the safety copy, delete last", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    const labels = Array.from(container.querySelectorAll(".restore-safety button"), (b) =>
      b.textContent?.trim()
    );
    expect(labels).toEqual([
      "Show safety copy",
      "Keep safety copy",
      "Undo restore",
      "Delete safety copy…",
    ]);
    expect(query("restore-safety-keep-hint")?.textContent).toBe(KEEP_HINT);
  });

  it("makes Undo restore the one primary action (undo-1, #7524)", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    const row = Array.from(container.querySelectorAll(".restore-safety__actions button"), (b) =>
      b.textContent?.trim()
    );
    expect(row).toEqual(["Keep safety copy", "Undo restore"]);
    expect(query("restore-safety-undo")!.className).toContain("ui-btn--primary");
    expect(container.querySelectorAll(".restore-safety .ui-btn--primary")).toHaveLength(1);
    // Show safety copy is a link; Delete has a row of its own.
    expect(query("restore-safety-show-file")!.className).toContain("ui-btn--link");
    const del = query("restore-safety-delete")!;
    expect(del.closest(".restore-safety__danger-row")).not.toBeNull();
    expect(del.closest(".restore-safety__actions")).toBeNull();
  });

  it("shows the safety copy's folder and keeps it on Keep safety copy", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    await click("restore-safety-show-file");
    expect(localOpenFolder).toHaveBeenCalledWith("/cfg/restore-safety");
    await click("restore-safety-keep");
    expect(dismissRestoreSafetyNotice).toHaveBeenCalledTimes(1);
    expect(deleteRestoreSafetyCopy).not.toHaveBeenCalled();
    expect(query("restore-safety-notice")).toBeNull();
  });

  it("asks before deleting the safety copy, saying Undo goes away", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    await render();
    await click("restore-safety-delete");
    expect(deleteRestoreSafetyCopy).not.toHaveBeenCalled();
    const dialog = query("restore-safety-delete-dialog");
    expect(dialog?.textContent).toMatch(/Delete the safety copy\?/);
    expect(dialog?.textContent).toMatch(/You can no longer undo this restore/);

    await click("restore-safety-delete-cancel");
    expect(deleteRestoreSafetyCopy).not.toHaveBeenCalled();
    expect(query("restore-safety-delete-dialog")).toBeNull();
    expect(query("restore-safety-notice")).not.toBeNull();

    await click("restore-safety-delete");
    await click("restore-safety-delete-confirm");
    expect(deleteRestoreSafetyCopy).toHaveBeenCalledTimes(1);
    expect(query("restore-safety-notice")).toBeNull();
  });

  it("shows a failed delete in place and keeps the notice", async () => {
    vi.mocked(getRestoreSafetyNotice).mockResolvedValue(RESTORED);
    vi.mocked(deleteRestoreSafetyCopy).mockRejectedValue(new Error("disk is read-only"));
    await render();
    await click("restore-safety-delete");
    await click("restore-safety-delete-confirm");
    expect(query("restore-safety-error")?.textContent).toMatch(/disk is read-only/);
    expect(query("restore-safety-delete-dialog")).toBeNull();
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
