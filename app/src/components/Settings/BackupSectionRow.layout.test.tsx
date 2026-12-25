/**
 * The restore preview row (#6732): the Merge/Replace select sits on its
 * label's line, and the section's explanation paragraphs go below it, instead
 * of the select trailing three paragraphs away from its label.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { BackupSectionPreview } from "@/types/backup";
import { BackupSectionRow } from "./BackupSectionRow";

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "BackupRestore.css"),
  "utf8"
);

const SETTINGS: BackupSectionPreview = {
  id: "settings",
  label: "Settings",
  status: "ok",
  message: null,
  schemaVersion: 1,
  supportedVersion: 1,
  supportsMerge: false,
  itemCount: 1,
  currentCount: 1,
  newCount: 0,
  conflictCount: 0,
  conflictNames: [],
  unchangedCount: 0,
  conflictsKeepExisting: false,
  notes: ["What may run on this computer stays as it is here.", "Not restored from this backup."],
};

let container: HTMLDivElement;
let root: Root;

function render(include: boolean) {
  act(() => {
    root.render(
      <ul>
        <BackupSectionRow
          section={SETTINGS}
          choice={{ include, mode: "replace", conflicts: "skip" }}
          restorable
          onChange={vi.fn()}
        />
      </ul>
    );
  });
}

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
}

describe("restore row layout (#6732)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("puts the Merge/Replace select on the label's line", () => {
    render(true);
    const select = q("backup-restore-mode-settings")!;
    const head = select.closest(".backup-restore__head")!;
    expect(head).toBeTruthy();
    expect(head.querySelector(".backup-restore__label")?.textContent).toContain("Settings");
  });

  it("puts the explanation paragraphs below the label line, not between it and the select", () => {
    render(true);
    const head = q("backup-restore-mode-settings")!.closest(".backup-restore__head")!;
    const body = head.parentElement!;
    const notes = Array.from(body.querySelectorAll('[data-testid="backup-restore-note-settings"]'));
    expect(notes).toHaveLength(2);
    for (const note of notes) {
      expect(head.contains(note)).toBe(false);
      // DOCUMENT_POSITION_FOLLOWING: each note comes after the head line.
      expect(head.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("stacks the body (head line, then paragraphs) and lays the head out as one row", () => {
    expect(ruleBody(".backup-restore__body")).toMatch(/flex-direction:\s*column/);
    const head = ruleBody(".backup-restore__head");
    expect(head).toMatch(/display:\s*flex/);
    expect(head).toMatch(/align-items:\s*center/);
    expect(head).toMatch(/justify-content:\s*space-between/);
  });
});
