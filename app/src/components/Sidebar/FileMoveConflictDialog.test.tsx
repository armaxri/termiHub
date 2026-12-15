import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { FileMoveConflictDialog } from "./FileMoveConflictDialog";
import type {
  PendingFileBatchConflict,
  PendingFileWriteConflict,
} from "@/hooks/useFileMoveTransfer";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => {
    root.render(ui);
  });
}

const dialog = () =>
  document.querySelector('[data-testid="file-move-conflict-dialog"]') as HTMLElement;

const perItem: PendingFileWriteConflict = {
  kind: "write",
  verb: "Upload",
  destDir: "/srv",
  name: "notes.txt",
  conflicts: ["notes.txt"],
  keepBothName: "notes (1).txt",
  batch: { index: 1, total: 2 },
};

const batch: PendingFileBatchConflict = {
  kind: "batch",
  verb: "Upload",
  destDir: "/srv",
  total: 3,
  conflicts: ["a.txt", "b.txt"],
  allowKeepBoth: true,
};

describe("FileMoveConflictDialog layout (#6547)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("gives the four-button per-item prompt the wide dialog", () => {
    render(
      <FileMoveConflictDialog
        pending={perItem}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
    expect(dialog().classList.contains("ui-modal--lg")).toBe(true);
    const labels = Array.from(dialog().querySelectorAll(".ui-modal__foot button")).map(
      (b) => b.textContent
    );
    expect(labels).toEqual(["Cancel upload", "Skip", "Keep both", "Upload and replace"]);
  });

  it("keeps a single-item prompt at the default width", () => {
    render(
      <FileMoveConflictDialog
        pending={{ ...perItem, batch: undefined }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
    expect(dialog().classList.contains("ui-modal--lg")).toBe(false);
  });

  it("spaces the batch question's choices apart from its message", () => {
    render(
      <FileMoveConflictDialog
        pending={batch}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
    const group = dialog().querySelector('[role="radiogroup"]')!;
    expect(group.classList.contains("file-move-conflict__choices")).toBe(true);
    expect(group.classList.contains("ui-radio-group")).toBe(true);
  });
});

describe("FileMoveConflictDialog batch confirm label (#6561)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  const confirmLabel = () =>
    Array.from(dialog().querySelectorAll(".ui-modal__foot button")).pop()?.textContent;

  it("says Skip all when every item exists and Skip is chosen", () => {
    const onBatchAnswer = vi.fn();
    render(
      <FileMoveConflictDialog
        pending={{ ...batch, total: 2 }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={onBatchAnswer}
      />
    );
    expect(confirmLabel()).toBe("Skip all");
    act(() => {
      (dialog().querySelectorAll(".ui-modal__foot button")[1] as HTMLElement).click();
    });
    expect(onBatchAnswer).toHaveBeenCalledWith({ choice: "skip" });
  });

  it("keeps the verb when some items are still written", () => {
    render(
      <FileMoveConflictDialog
        pending={batch}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
    expect(confirmLabel()).toBe("Upload");
  });

  it("names replace when every item exists and Replace is chosen", () => {
    render(
      <FileMoveConflictDialog
        pending={{ ...batch, total: 2 }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
    act(() => {
      (
        document.querySelector('[data-testid="file-batch-conflict-replace"]') as HTMLElement
      ).click();
    });
    expect(confirmLabel()).toBe("Upload and replace");
  });
});

describe("FileMoveConflictDialog size and date of both copies (#6621)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  const details = {
    existing: { size: 1834, modified: "2026-10-01T12:00:00Z" },
    incoming: { size: 2048, modified: "2026-11-15T09:30:00Z" },
  };
  const details$ = () => dialog().querySelector('[data-testid="file-conflict-details"]');

  it("shows them on a batch's per-item prompt", () => {
    render(
      <FileMoveConflictDialog
        pending={{ ...perItem, ...details }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
    expect(details$()?.textContent).toContain("1.8 KB");
    expect(details$()?.textContent).toContain("2.0 KB");
    expect(details$()?.textContent).toContain("Newer");
  });

  it("shows them on a single upload's prompt", () => {
    render(
      <FileMoveConflictDialog
        pending={{ ...perItem, ...details, batch: undefined }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onKeepBoth={vi.fn()}
      />
    );
    expect(details$()?.textContent).toContain("2.0 KB");
  });

  it("shows nothing when neither copy has details", () => {
    render(
      <FileMoveConflictDialog
        pending={perItem}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
    expect(details$()).toBeNull();
  });
});

describe("FileMoveConflictDialog 'Do the same for the rest' contrast (#6621)", () => {
  it("draws the checkbox label in --text-primary, like the radio labels", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const css = readFileSync(join(process.cwd(), "app/src/components/ui/ui.css"), "utf8");
    const rule = css.match(/\.ui-confirm__ask-again \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("color: var(--text-primary);");
    expect(rule).not.toContain("--text-secondary");
  });
});
