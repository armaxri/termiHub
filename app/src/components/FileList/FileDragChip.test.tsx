/** The file drag chip says what releasing does where the pointer is (#8932). */
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FileEntry } from "@/types/connection";
import { FileDragChip, fileDragChipText, fileDropTargetName } from "./FileDragChip";

const entry = (name: string, isDirectory = false): FileEntry => ({
  name,
  path: `/home/${name}`,
  isDirectory,
  size: 0,
  modified: "",
  permissions: null,
  writable: null,
});
const notes = [entry("notes.md")];

describe("fileDragChipText", () => {
  it("names the folder the rows go into", () => {
    expect(fileDragChipText(notes, "move", { kind: "folder", name: "projects" })).toBe(
      "Move “notes.md” into “projects”"
    );
    expect(
      fileDragChipText([entry("a"), entry("b")], "copy", { kind: "folder", name: "projects" })
    ).toBe("Copy 2 items into “projects”");
  });

  it("says where to drop over nothing", () => {
    expect(fileDragChipText(notes, "move", { kind: "none" })).toBe("Drop on a folder to move");
    expect(fileDragChipText(notes, "copy", { kind: "none" })).toBe("Drop on a folder to copy");
  });

  it("names the terminal the path is typed into, and gives a refusal as it is", () => {
    expect(fileDragChipText(notes, "move", { kind: "terminal", name: "zsh" })).toBe(
      "Type the path of “notes.md” into “zsh”"
    );
    expect(fileDragChipText(notes, "move", { kind: "refused", hint: "Can't x" })).toBe("Can't x");
  });
});

describe("fileDropTargetName", () => {
  it("uses the folder row's name, else the folder's last segment", () => {
    expect(
      fileDropTargetName({ type: "file-dest", destDir: "/a/b", destEntry: entry("b", true) })
    ).toBe("b");
    expect(fileDropTargetName({ type: "file-dest", destDir: "/srv/www" })).toBe("www");
    expect(fileDropTargetName({ type: "file-dest", destDir: "/" })).toBe("/");
  });
});

describe("FileDragChip", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  function render(node: React.ReactNode): HTMLElement {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(node));
    return host;
  }

  it("dims the chip over nothing and offers the copy modifier while moving", () => {
    const host = render(
      <FileDragChip
        entries={notes}
        operation="move"
        target={{ kind: "none" }}
        copyHint
        testId="c"
      />
    );
    const chip = host.querySelector('[data-testid="c"]')!;
    expect(chip.className).toContain("ui-drag-preview--idle");
    expect(host.querySelector('[data-testid="c-copy-hint"]')?.textContent).toBe("Alt: copy");
  });

  it("drops the copy hint while copying and over a terminal", () => {
    const host = render(
      <>
        <FileDragChip
          entries={notes}
          operation="copy"
          target={{ kind: "folder", name: "p" }}
          copyHint
          testId="a"
        />
        <FileDragChip
          entries={notes}
          operation="move"
          target={{ kind: "terminal", name: "zsh" }}
          copyHint
          testId="b"
        />
      </>
    );
    expect(host.querySelector('[data-testid="a-copy-hint"]')).toBeNull();
    expect(host.querySelector('[data-testid="b-copy-hint"]')).toBeNull();
  });

  it("shows a refusal with the refused look", () => {
    const host = render(
      <FileDragChip
        entries={notes}
        operation="move"
        target={{ kind: "refused", hint: "Can't move “notes.md” into itself" }}
        testId="r"
      />
    );
    const chip = host.querySelector('[data-testid="r"]')!;
    expect(chip.getAttribute("data-refused")).toBe("true");
    expect(chip.textContent).toBe("Can't move “notes.md” into itself");
  });
});
