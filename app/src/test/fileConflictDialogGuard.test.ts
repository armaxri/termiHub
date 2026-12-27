// @vitest-environment node
/**
 * One file-conflict question in the app (#8039). Copying, moving, pasting,
 * uploading, renaming and creating onto a name that already exists all ask
 * through the file browser's `FileMoveConflictDialog` — Replace, Keep both,
 * Skip, per item for several files — with its path wrapping. A view that
 * hand-rolls its own "already exists … replace?" prompt again (as the
 * transfer view once did) fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** The one component that may word a file conflict question. */
const SHARED_DIALOG = "components/Sidebar/FileMoveConflictDialog.tsx";

/** Every non-test component source under `dir` (relative to `src/`). */
function componentSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(`${SRC}${dir}`)) {
    const rel = `${dir}/${name}`;
    if (statSync(`${SRC}${rel}`).isDirectory()) out.push(...componentSources(rel));
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(rel);
  }
  return out;
}

/** The wording of a file conflict question: "x already exist(s) in <folder>". */
const CONFLICT_QUESTION = /already exists? in \$\{/;

describe("one file-conflict question (#8039)", () => {
  const files = componentSources("components");

  it("words a file conflict question only in the shared dialog", () => {
    const offenders = files.filter(
      (file) =>
        file !== SHARED_DIALOG && CONFLICT_QUESTION.test(readFileSync(`${SRC}${file}`, "utf8"))
    );
    expect(offenders).toEqual([]);
  });

  it("the shared dialog still words it (the guard is not vacuous)", () => {
    expect(readFileSync(`${SRC}${SHARED_DIALOG}`, "utf8")).toMatch(CONFLICT_QUESTION);
  });

  it("the transfer view asks through the shared dialog", () => {
    const source = readFileSync(`${SRC}components/TransferView/TransferView.tsx`, "utf8");
    expect(source).toMatch(/<FileMoveConflictDialog\b/);
    expect(source).not.toMatch(/<ConfirmDialog\b/);
  });

  it("the file editor's Download asks through the shared dialog (#9436)", () => {
    const source = readFileSync(`${SRC}components/FileEditor/FileEditor.tsx`, "utf8");
    expect(source).toMatch(/<FileMoveConflictDialog\b/);
    expect(source).not.toMatch(/downloadSessionFile/);
  });

  it("the shared dialog wraps its paths instead of scrolling sideways", () => {
    expect(readFileSync(`${SRC}${SHARED_DIALOG}`, "utf8")).toMatch(/<BreakableToken\b/);
  });
});
