/**
 * The restore preview after the 2026-12-25 review (#8701): a section with
 * nothing new starts unticked and a restore that would change nothing never
 * restarts termiHub; Back returns to the file step with the file and
 * passphrase kept; "N differ" names the differing items.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useAppStore } from "@/store/appStore";
import type { BackupRestorePreview, BackupSectionPreview } from "@/types/backup";
import {
  BackupRestoreDialog,
  buildRestoreRequest,
  choiceChangesSection,
  defaultChoices,
  NOTHING_CHANGES_TEXT,
} from "./BackupRestoreDialog";
import { differingNames, sectionSummary } from "./BackupSectionRow";

vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return {
    ...actual,
    readBackupHeader: vi.fn(),
    previewBackupRestore: vi.fn(),
    applyBackupRestore: vi.fn(),
    restartAfterBackupRestore: vi.fn(),
  };
});

vi.mock("@/utils/appRestartGuard", () => ({ confirmAppRestart: vi.fn() }));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
  };
});

import { applyBackupRestore, previewBackupRestore, readBackupHeader } from "@/services/api";
import { confirmAppRestart } from "@/utils/appRestartGuard";

const PASSPHRASE = "correct horse battery staple";
const FILE_TEXT = '{"format":"termihub-backup"}';

function section(overrides: Partial<BackupSectionPreview>): BackupSectionPreview {
  return {
    id: "connections",
    label: "Connections",
    status: "ok",
    message: null,
    schemaVersion: 1,
    supportedVersion: 1,
    supportsMerge: true,
    itemCount: 1,
    currentCount: 1,
    newCount: 0,
    conflictCount: 0,
    conflictNames: [],
    unchangedCount: 1,
    conflictsKeepExisting: false,
    notes: [],
    ...overrides,
  };
}

/** Connections the user already has, exactly as backed up. */
const UNCHANGED = section({});
const WITH_NEW = section({ id: "macros", label: "Macros", itemCount: 2, newCount: 1 });

function previewOf(...sections: BackupSectionPreview[]): BackupRestorePreview {
  return {
    createdAt: "2026-12-25T00:00:00Z",
    appVersion: "0.1.0",
    encrypted: true,
    switchedOff: [],
    sections,
    credentials: null,
  };
}

describe("nothing-new sections (#8701)", () => {
  it("start unticked; a section with something new starts ticked", () => {
    const choices = defaultChoices(previewOf(UNCHANGED, WITH_NEW));
    expect(choices.connections.include).toBe(false);
    expect(choices.macros.include).toBe(true);
  });

  it("say 'nothing new' instead of counting zeros", () => {
    expect(sectionSummary(UNCHANGED)).toBe("1 in backup · nothing new");
    expect(sectionSummary(WITH_NEW)).toBe("2 in backup · 1 new · 1 unchanged");
  });

  it("are left out of the restore even when ticked on Merge", () => {
    const preview = previewOf(UNCHANGED, WITH_NEW);
    const choices = defaultChoices(preview);
    choices.connections.include = true;
    expect(buildRestoreRequest(preview, choices, null).sections.map((s) => s.id)).toEqual([
      "macros",
    ]);
  });

  it("count as a change only where the choice really changes the store", () => {
    const merge = { include: true, mode: "merge" as const, conflicts: "skip" as const };
    const replace = { ...merge, mode: "replace" as const };
    expect(choiceChangesSection(UNCHANGED, merge)).toBe(false);
    expect(choiceChangesSection(UNCHANGED, replace)).toBe(false);
    // Replace removes the item that is only here.
    expect(choiceChangesSection(section({ currentCount: 2 }), replace)).toBe(true);
    const differing = section({ conflictCount: 1, unchangedCount: 0, conflictNames: ["web"] });
    expect(choiceChangesSection(differing, merge)).toBe(false);
    expect(choiceChangesSection(differing, { ...merge, conflicts: "overwrite" })).toBe(true);
    expect(
      choiceChangesSection(
        { ...differing, conflictsKeepExisting: true },
        {
          ...merge,
          conflicts: "overwrite",
        }
      )
    ).toBe(false);
    // A note says the restore brings something the counts do not show.
    expect(choiceChangesSection(section({ notes: ["2 publisher keys"] }), merge)).toBe(true);
  });
});

describe("differing items by name (#8701)", () => {
  it("lists the named items and how many more there are", () => {
    const names = Array.from({ length: 10 }, (_, i) => `server-${i}`);
    expect(differingNames(section({ conflictCount: 12, conflictNames: names }))).toEqual([
      ...names,
      "and 2 more",
    ]);
    expect(differingNames(section({ conflictCount: 1, conflictNames: ["web"] }))).toEqual(["web"]);
  });
});

let container: HTMLDivElement;
let root: Root;

const query = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

async function click(testId: string) {
  await act(async () => {
    query(testId)!.click();
  });
}

function typePassphrase(value: string) {
  const input = query("backup-restore-passphrase") as HTMLInputElement;
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openPreview() {
  act(() => root.render(<BackupRestoreDialog open onOpenChange={() => {}} />));
  await click("backup-restore-choose-file");
  typePassphrase(PASSPHRASE);
  await click("backup-restore-preview");
}

describe("BackupRestoreDialog preview (#8701)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
    vi.mocked(openFileDialog).mockResolvedValue("/tmp/termihub-backup.json");
    vi.mocked(readTextFile).mockResolvedValue(FILE_TEXT);
    vi.mocked(readBackupHeader).mockResolvedValue({
      createdAt: "2026-12-25T00:00:00Z",
      appVersion: "0.1.0",
      encrypted: true,
      needsPassphrase: true,
    });
    vi.mocked(previewBackupRestore).mockResolvedValue(previewOf(UNCHANGED));
    vi.mocked(confirmAppRestart).mockResolvedValue(true);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("does not restart for a restore that changes nothing", async () => {
    await openPreview();
    expect(query("backup-restore-include-connections")!.getAttribute("aria-checked")).toBe("false");
    await click("backup-restore-include-connections");
    const submit = query("backup-restore-submit") as HTMLButtonElement;
    expect(submit.textContent).toBe("Restore");
    expect(submit.disabled).toBe(true);
    expect(query("backup-restore-nothing-chosen")!.textContent).toBe(NOTHING_CHANGES_TEXT);
    await click("backup-restore-submit");
    expect(confirmAppRestart).not.toHaveBeenCalled();
    expect(applyBackupRestore).not.toHaveBeenCalled();
  });

  it("still restarts once a ticked section brings something new", async () => {
    vi.mocked(previewBackupRestore).mockResolvedValue(previewOf(UNCHANGED, WITH_NEW));
    await openPreview();
    expect(query("backup-restore-submit")!.textContent).toBe("Restore and restart");
  });

  it("goes Back to the file step with the file and passphrase kept", async () => {
    await openPreview();
    // Back takes Cancel's place past the first step, as in Back up.
    const footer = Array.from(document.querySelectorAll(".ui-modal__foot button")).map((b) =>
      b.textContent?.trim()
    );
    expect(footer).toEqual(["Back", "Restore"]);
    await click("backup-restore-back");
    expect(query("backup-restore-preview-panel")).toBeNull();
    expect(query("backup-restore-file-name")!.textContent).toBe("termihub-backup.json");
    expect((query("backup-restore-passphrase") as HTMLInputElement).value).toBe(PASSPHRASE);
    await click("backup-restore-preview");
    expect(previewBackupRestore).toHaveBeenCalledTimes(2);
    expect(previewBackupRestore).toHaveBeenLastCalledWith(FILE_TEXT, PASSPHRASE);
    expect(query("backup-restore-preview-panel")).not.toBeNull();
  });

  it("names the differing items under the section", async () => {
    vi.mocked(previewBackupRestore).mockResolvedValue(
      previewOf(
        section({
          conflictCount: 2,
          unchangedCount: 0,
          currentCount: 2,
          itemCount: 2,
          conflictNames: ["web", "db"],
        })
      )
    );
    await openPreview();
    const differ = query("backup-restore-differ-connections")!;
    expect(differ.querySelector("summary")!.textContent).toBe("Which ones differ");
    expect(Array.from(differ.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "web",
      "db",
    ]);
  });
});
