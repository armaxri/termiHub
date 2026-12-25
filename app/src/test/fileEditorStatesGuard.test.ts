// @vitest-environment node
/**
 * The file editor's states come from the shared components (#8665): same look,
 * same implementation. Its full-pane states (loading, a failed open, the
 * large-file guard, a binary file) are the shared `EmptyState` card through
 * `EditorStatePane`, and its notices above the buffer (connection, changed on
 * disk, deleted or moved, grew too large, save error, read-only, sudo, FTP,
 * encoding, line endings) are the shared `PaneNotice` through `EditorNotice`.
 * An editor view that hand-builds a pane or a banner again (its own markup,
 * live role and CSS) fails here.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = fileURLToPath(new URL("../components/FileEditor/", import.meta.url));
const read = (name: string) => readFileSync(`${DIR}${name}`, "utf8");

/** Every non-test component source of the editor. */
const SOURCES = readdirSync(DIR).filter((n) => /\.tsx$/.test(n) && !/\.test\.tsx$/.test(n));

/** Each notice above the buffer: its component file and its root test id. */
const NOTICES: [file: string, testId: string][] = [
  ["EditorLinkBanner.tsx", "file-editor-link-banner"],
  ["FileGoneBanner.tsx", "file-editor-gone-banner"],
  ["FileConflictBanner.tsx", "file-editor-disk-changed-banner"],
  ["LargeReloadNotice.tsx", "file-editor-large-reload-banner"],
  ["SaveErrorBanner.tsx", "file-editor-save-error"],
  ["EditorAdvisoryNotice.tsx", "file-editor-encoding-banner"],
  ["EditorAdvisoryNotice.tsx", "file-editor-readonly-banner"],
  ["EditorAdvisoryNotice.tsx", "file-editor-ftp-note"],
  ["EditorAdvisoryNotice.tsx", "file-editor-eol-banner"],
];

/** Each full-pane state in place of the editor: its component file and root test id. */
const PANES: [file: string, testId: string][] = [
  ["EditorLoadingPane.tsx", "file-editor-loading"],
  ["EditorLoadError.tsx", "file-editor-error"],
  ["EditorLargeFileGuard.tsx", "file-editor-large-file-guard"],
  ["EditorBinaryFile.tsx", "file-editor-binary"],
];

/** The component name of a file ("SaveErrorBanner.tsx" -> "SaveErrorBanner"). */
const component = (file: string) => file.replace(/\.tsx$/, "");

/** The opening tag (up to its test id) of the element that carries `testId`. */
function ownerTag(source: string, testId: string): string | null {
  const at = source.indexOf(`data-testid="${testId}"`);
  if (at < 0) return null;
  const open = source.lastIndexOf("<", at);
  return source.slice(open, source.indexOf(/\s/.exec(source.slice(open))![0], open));
}

describe("file editor states come from the shared components (#8665)", () => {
  it("the wrappers are the shared PaneNotice and EmptyState", () => {
    expect(read("EditorNotice.tsx")).toMatch(/<PaneNotice\b/);
    expect(read("EditorStatePane.tsx")).toMatch(/<EmptyState\b/);
  });

  it.each(NOTICES)("%s renders %s as the shared notice", (file, testId) => {
    expect(ownerTag(read(file), testId)).toBe("<EditorNotice");
  });

  it.each(PANES)("%s renders %s as the shared full-pane state", (file, testId) => {
    expect(ownerTag(read(file), testId)).toBe("<EditorStatePane");
  });

  it("FileEditor shows every notice and pane through those components", () => {
    const editor = read("FileEditor.tsx");
    for (const [file] of [...NOTICES, ...PANES]) {
      expect(editor).toMatch(new RegExp(`<${component(file)}\\b`));
    }
  });

  it("no editor view hand-builds a status or alert strip", () => {
    // The connection badge in the toolbar is a status chip, not a banner.
    const offenders = SOURCES.filter(
      (file) => file !== "EditorLinkBadge.tsx" && /role="(status|alert)"/.test(read(file))
    );
    expect(offenders).toEqual([]);
  });

  it("the editor's stylesheet has no per-banner or per-pane rules left", () => {
    const css = read("FileEditor.css");
    expect(css).not.toMatch(
      /\.file-editor__(\w+-)*banner|\.file-editor__(save-error|error|loading|large-file|ftp-note)\b/
    );
  });
});
