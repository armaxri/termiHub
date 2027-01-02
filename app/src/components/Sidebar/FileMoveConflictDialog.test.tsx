import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { FileMoveConflictDialog } from "./FileMoveConflictDialog";
import type {
  PendingFileBatchConflict,
  PendingFileMoveConflict,
  PendingFileWriteConflict,
} from "@/hooks/useFileMoveTransfer";
import type { FileEntry } from "@/types/connection";
import { tf } from "@/i18n/catalog";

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

describe("FileMoveConflictDialog folder merge wording (#9132)", () => {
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

  const title = () => dialog().querySelector(".ui-modal__title, h2")?.textContent ?? "";
  const buttons = () =>
    Array.from(dialog().querySelectorAll(".ui-modal__foot button")).map((b) => b.textContent);
  const show = (pending: React.ComponentProps<typeof FileMoveConflictDialog>["pending"]) =>
    render(
      <FileMoveConflictDialog
        pending={pending}
        onConfirm={vi.fn()}
        onKeepBoth={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );

  const folderUpload: PendingFileWriteConflict = {
    kind: "write",
    verb: "Upload",
    destDir: "/srv",
    name: "projects",
    conflicts: ["projects"],
    keepBothName: "projects (1)",
    mergesFolder: true,
  };

  it("asks a single folder upload to merge, not replace", () => {
    show(folderUpload);
    expect(title()).toBe("Merge into \u201cprojects\u201d?");
    expect(dialog().textContent).toContain(
      "Files with the same name inside it will be replaced; other files there stay."
    );
    expect(dialog().textContent).not.toMatch(/Replace it/);
    expect(buttons()).toEqual(["Skip", "Keep both", "Merge"]);
  });

  it("asks a batch's per-item folder prompt to merge", () => {
    show({ ...folderUpload, batch: { index: 1, total: 2 } });
    expect(title()).toBe("Merge into \u201cprojects\u201d?");
    expect(buttons()).toEqual(["Cancel upload", "Skip", "Keep both", "Merge"]);
  });

  it("keeps a file upload's replace wording", () => {
    show({ ...folderUpload, name: "a.txt", conflicts: ["a.txt"], mergesFolder: undefined });
    expect(title()).toBe("Upload and replace?");
    expect(dialog().textContent).toContain("Replace it or keep both");
    expect(buttons()).toEqual(["Skip", "Keep both", "Upload and replace"]);
  });

  it("keeps the replace wording when the folder could not be checked", () => {
    show({ ...folderUpload, conflicts: null });
    expect(title()).toBe("Upload and replace?");
  });

  const pickReplace = () =>
    act(() => {
      (
        document.querySelector('[data-testid="file-batch-conflict-replace"]') as HTMLElement
      ).click();
    });
  const confirmLabel = () => buttons().pop();

  it("names folders as merged in the batch question", () => {
    show({ ...batch, total: 2, conflicts: ["src", "docs"], folders: ["src", "docs"] });
    expect(dialog().textContent).toContain("Merge them");
    expect(dialog().textContent).not.toContain("Replace them");
    expect(dialog().textContent).toContain("Folders are merged");
    pickReplace();
    expect(confirmLabel()).toBe("Merge");
  });

  it("says replace files, merge folders for a mixed batch", () => {
    show({ ...batch, total: 2, conflicts: ["a.txt", "src"], folders: ["src"] });
    expect(dialog().textContent).toContain("Replace files, merge folders");
    pickReplace();
    expect(confirmLabel()).toBe("Replace and merge");
  });

  it("keeps a file batch's replace wording", () => {
    show({ ...batch, total: 2 });
    expect(dialog().textContent).toContain("Replace them");
    expect(dialog().textContent).not.toContain("merge");
    pickReplace();
    expect(confirmLabel()).toBe("Upload and replace");
  });

  const dir = (name: string, isDirectory: boolean): FileEntry => ({
    name,
    path: `/home/${name}`,
    isDirectory,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  });
  const copy: PendingFileMoveConflict = {
    entries: [dir("projects", true)],
    destDir: "/srv",
    operation: "copy",
    conflicts: ["projects"],
    folders: ["projects"],
  };

  it("asks a folder copy or paste to merge", () => {
    show(copy);
    expect(title()).toBe("Merge into \u201cprojects\u201d?");
    expect(buttons()).toEqual(["Cancel", "Merge"]);
    show({ ...copy, fromClipboard: true });
    expect(title()).toBe("Merge into \u201cprojects\u201d?");
  });

  it("says replace files and merge folders for a mixed copy", () => {
    show({
      ...copy,
      entries: [dir("a.txt", false), dir("projects", true)],
      conflicts: ["a.txt", "projects"],
    });
    expect(title()).toBe("Replace files and merge folders?");
    expect(buttons()).toEqual(["Cancel", "Replace and merge"]);
  });

  it("keeps a file copy's replace wording", () => {
    show({ ...copy, entries: [dir("a.txt", false)], conflicts: ["a.txt"], folders: undefined });
    expect(title()).toBe("Copy and replace?");
    expect(dialog().textContent).toContain("Replace it?");
    expect(buttons()).toEqual(["Cancel", "Copy and replace"]);
  });
});

describe("FileMoveConflictDialog merge count and blocked moves (#9154)", () => {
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

  const title = () => dialog().querySelector(".ui-modal__title, h2")?.textContent ?? "";
  const confirm = () =>
    dialog().querySelector('[data-testid="file-move-conflict-confirm"]') as HTMLButtonElement;
  const isDanger = () => confirm().className.includes("ui-btn--danger");
  const show = (pending: React.ComponentProps<typeof FileMoveConflictDialog>["pending"]) =>
    render(
      <FileMoveConflictDialog
        pending={pending}
        onConfirm={vi.fn()}
        onKeepBoth={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
  const folder = (path: string, isDirectory = true): FileEntry => ({
    name: path.split("/").pop() ?? path,
    path,
    isDirectory,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  });
  const copy: PendingFileMoveConflict = {
    entries: [folder("/home/projects")],
    destDir: "/srv",
    operation: "copy",
    conflicts: ["projects"],
    folders: ["projects"],
  };

  it("shows how many files a folder copy replaces, with the danger button", () => {
    show({ ...copy, replacedInside: 3 });
    expect(dialog().textContent).toContain("3 files with the same name will be replaced");
    expect(isDanger()).toBe(true);
  });

  it("is a plain Merge when no file inside has the same name", () => {
    show({ ...copy, replacedInside: 0 });
    expect(dialog().textContent).toContain("nothing is replaced");
    expect(confirm().textContent).toBe("Merge");
    expect(isDanger()).toBe(false);
  });

  it("keeps the danger button when the count is unknown", () => {
    show({ ...copy, replacedInside: null });
    expect(dialog().textContent).toContain("Files with the same name inside it will be replaced");
    expect(isDanger()).toBe(true);
  });

  it("counts in a mixed copy and stays a danger (its files are replaced)", () => {
    show({
      ...copy,
      entries: [folder("/home/a.txt", false), folder("/home/projects")],
      conflicts: ["a.txt", "projects"],
      replacedInside: 0,
    });
    expect(dialog().textContent).toContain("nothing is replaced");
    expect(isDanger()).toBe(true);
  });

  const upload: PendingFileWriteConflict = {
    kind: "write",
    verb: "Upload",
    destDir: "/srv",
    name: "projects",
    conflicts: ["projects"],
    keepBothName: "projects (1)",
    mergesFolder: true,
  };

  it("counts in a single folder upload", () => {
    show({ ...upload, replacedInside: 1 });
    expect(dialog().textContent).toContain("1 file with the same name will be replaced");
    expect(isDanger()).toBe(true);
    show({ ...upload, replacedInside: 0 });
    expect(isDanger()).toBe(false);
  });

  it("counts in a batch's per-item folder prompt", () => {
    show({ ...upload, replacedInside: 0, batch: { index: 1, total: 2 } });
    expect(isDanger()).toBe(false);
    show({ ...upload, replacedInside: 2, batch: { index: 1, total: 2 } });
    expect(isDanger()).toBe(true);
  });

  it("counts in the batch question and merges plainly when nothing is replaced", () => {
    const batchMerge: PendingFileBatchConflict = {
      ...batch,
      total: 2,
      conflicts: ["src", "docs"],
      folders: ["src", "docs"],
      replacedInside: 0,
    };
    const pickMerge = () =>
      act(() => {
        (
          document.querySelector('[data-testid="file-batch-conflict-replace"]') as HTMLElement
        ).click();
      });
    show(batchMerge);
    pickMerge();
    expect(dialog().textContent).toContain("nothing is replaced");
    expect(isDanger()).toBe(false);
    show({ ...batchMerge, replacedInside: 4 });
    pickMerge();
    expect(dialog().textContent).toContain("4 files with the same name will be replaced");
    expect(isDanger()).toBe(true);
  });

  it("says a move onto an existing folder can't be done, and can't confirm", () => {
    show({
      entries: [folder("/home/projects")],
      destDir: "/srv",
      operation: "move",
      conflicts: ["projects"],
      blocked: ["projects"],
    });
    expect(title()).toBe("Can’t move onto the folder “projects”");
    expect(dialog().textContent).toContain("can’t replace or merge into a folder");
    expect(dialog().textContent).not.toMatch(/Replace it\?|Move and replace/);
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
    expect(isDanger()).toBe(false);
    expect(
      dialog().querySelector('[data-testid="file-move-conflict-confirm-reason"]')?.textContent
    ).toBe("A folder of the same name is in the way");
  });

  it("says a rename onto an existing folder can't be done", () => {
    show({ ...upload, verb: "Rename", keepBothName: null, mergesFolder: undefined, blocked: true });
    expect(title()).toBe("Can’t rename onto the folder “projects”");
    expect(confirm().getAttribute("aria-disabled")).toBe("true");
  });
});

describe("FileMoveConflictDialog in-place replace warning (#9214, #9741)", () => {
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

  const report: PendingFileWriteConflict = {
    kind: "write",
    verb: "Upload",
    destDir: "/srv",
    name: "report.pdf",
    conflicts: ["report.pdf"],
    keepBothName: "report (1).pdf",
  };

  const warningEl = () =>
    document.querySelector<HTMLElement>('[data-testid="file-move-conflict-in-place"]');
  const warning = () => warningEl()?.textContent ?? null;

  function show(pending: PendingFileWriteConflict | PendingFileBatchConflict) {
    render(
      <FileMoveConflictDialog
        pending={pending}
        onConfirm={vi.fn()}
        onKeepBoth={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
  }

  it("says an in-place replace leaves the file partly written if the upload stops", () => {
    show({ ...report, inPlace: true });
    expect(warning()).toBe(
      tf("transfer.conflict.inPlace.one", { verb: "upload", name: "“report.pdf”" })
    );
    expect(warning()).toBe(
      "This server can't replace the file in one step. If the upload stops, “report.pdf” is left partly written."
    );
  });

  it("draws the warning as the shared warning Callout, not plain text (#9741)", () => {
    show({ ...report, inPlace: true });
    expect(warningEl()?.classList.contains("ui-callout")).toBe(true);
    expect(warningEl()?.getAttribute("data-tone")).toBe("warning");
    expect(warningEl()?.querySelector(".ui-callout__icon svg")).not.toBeNull();
  });

  it("says nothing when the server swaps files safely or could not tell", () => {
    show(report);
    expect(warning()).toBeNull();
    show({ ...report, inPlace: false });
    expect(warning()).toBeNull();
  });

  it("warns on a batch's per-file prompt too", () => {
    show({ ...report, inPlace: true, batch: { index: 1, total: 2 } });
    expect(warning()).toContain("is left partly written");
    expect(warningEl()?.classList.contains("ui-callout")).toBe(true);
  });

  it("says nothing when the destination could not be listed", () => {
    show({ ...report, conflicts: null, inPlace: true });
    expect(warning()).toBeNull();
  });

  describe("the multi-file question (#9741)", () => {
    const many: PendingFileBatchConflict = {
      kind: "batch",
      verb: "Upload",
      destDir: "/srv",
      total: 3,
      conflicts: ["a.txt", "b.txt"],
      allowKeepBoth: true,
    };

    it("warns on a server that replaces files in place", () => {
      show({ ...many, inPlace: true });
      expect(warning()).toBe(
        "This server can't replace files in one step. If the upload stops, the files it was replacing are left partly written."
      );
      expect(warningEl()?.classList.contains("ui-callout")).toBe(true);
      expect(warningEl()?.getAttribute("data-tone")).toBe("warning");
    });

    it("names a copy's verb", () => {
      show({ ...many, verb: "Copy", inPlace: true });
      expect(warning()).toContain("If the copy stops");
    });

    it("stays quiet on a server that swaps files safely", () => {
      show(many);
      expect(warning()).toBeNull();
      show({ ...many, inPlace: false });
      expect(warning()).toBeNull();
    });

    it("stays quiet when the destination could not be listed", () => {
      show({ ...many, conflicts: null, inPlace: true });
      expect(warning()).toBeNull();
    });
  });
});

describe("FileMoveConflictDialog names the folder, not its path (#10185)", () => {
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

  const DEEP = "/Users/visual/work/product-run/20261217T111746Z/shots/transfer";
  /** How many times `text` appears in the dialog: the full path only once, on its own line. */
  const count = (text: string) => dialog().textContent!.split(text).length - 1;
  const pathLine = () =>
    dialog().querySelector('[data-testid="file-move-conflict-path"]') as HTMLElement | null;

  it("names only the destination folder in an upload's sentence and shows the path once below", () => {
    render(
      <FileMoveConflictDialog
        pending={{
          kind: "write",
          verb: "Copy",
          destDir: DEEP,
          name: "report.txt",
          conflicts: ["report.txt"],
          keepBothName: "report (1).txt",
        }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(dialog().textContent).toContain(
      "“report.txt” already exists in “transfer”. Replace it or keep both as “report (1).txt”?"
    );
    expect(count(DEEP)).toBe(1);
    expect(pathLine()?.textContent).toBe(DEEP);
    expect(pathLine()?.classList.contains("file-dialog-path")).toBe(true);
  });

  it("names only the folder in a move's sentence", () => {
    const pending: PendingFileMoveConflict = {
      entries: [],
      operation: "copy",
      destDir: DEEP,
      conflicts: ["a.txt"],
    };
    render(<FileMoveConflictDialog pending={pending} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(dialog().textContent).toContain("“a.txt” already exists in “transfer”. Replace it?");
    expect(pathLine()?.textContent).toBe(DEEP);
  });

  it("names only the folder in the multi-item question", () => {
    render(
      <FileMoveConflictDialog
        pending={{ ...batch, destDir: "/srv/app" }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
    expect(dialog().textContent).toContain(
      "2 of 3 items already exist in “app”: “a.txt”, “b.txt”."
    );
    expect(pathLine()?.textContent).toBe("/srv/app");
  });

  it("names only the folder when the folder could not be checked", () => {
    render(
      <FileMoveConflictDialog
        pending={{ ...perItem, batch: undefined, destDir: DEEP, conflicts: null }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(dialog().textContent).toContain("Could not check “transfer” for existing items.");
    expect(pathLine()?.textContent).toBe(DEEP);
  });

  it("names only the folder in a per-item prompt of a batch", () => {
    render(
      <FileMoveConflictDialog
        pending={{ ...perItem, destDir: DEEP }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onBatchAnswer={vi.fn()}
      />
    );
    expect(dialog().textContent).toContain(
      "Conflict 1 of 2. “notes.txt” already exists in “transfer”."
    );
    expect(pathLine()?.textContent).toBe(DEEP);
  });
});
