// @vitest-environment node
/**
 * One failure line in the app (#8577, #8616, #8618). A failed result shown in
 * place, in a dialog, a settings panel or beside a field, renders through
 * `InlineStatus kind="error"` (or a field's own `error`), which draws the
 * failure glyph, so a failure never differs from other text by colour alone.
 * A component that hand-rolls a red `<p className="…__error">` paragraph again
 * fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/**
 * Raw failure paragraphs still allowed, each with the issue that removes it.
 * Keep this list shrinking.
 */
const ALLOWED: Record<string, string> = {};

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

/**
 * A `<p>` whose class names a failure (`x__error`, `x__path-error`,
 * `x--error`), up to its closing tag.
 */
const ERROR_PARAGRAPH = /<p\s[^>]*?className="[^"]*?[\w-]*[-_]error(?=["\s])[^"]*"[\s\S]*?<\/p>/g;

/** The failure glyph; a paragraph that draws it already says "failed" without colour. */
const FAILURE_GLYPH = /MEANING_ICONS\.failure/;

/** The raw failure paragraphs in `source`, with their line numbers. */
function rawFailureParagraphs(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(ERROR_PARAGRAPH)) {
    if (FAILURE_GLYPH.test(match[0])) continue;
    const line = source.slice(0, match.index).split("\n").length;
    found.push(`line ${line}: ${match[0].split("\n")[0].trim()}`);
  }
  return found;
}

describe("one failure line (#8616)", () => {
  const files = componentSources("components");

  it("draws no raw red failure paragraph outside InlineStatus", () => {
    const offenders = files
      .filter((file) => !(file in ALLOWED))
      .flatMap((file) =>
        rawFailureParagraphs(readFileSync(`${SRC}${file}`, "utf8")).map((hit) => `${file} ${hit}`)
      );
    expect(offenders).toEqual([]);
  });

  it("each allowed file still has its raw paragraph (drop it from the list once fixed)", () => {
    for (const file of Object.keys(ALLOWED)) {
      expect(rawFailureParagraphs(readFileSync(`${SRC}${file}`, "utf8")), file).not.toEqual([]);
    }
  });

  it("catches a raw failure paragraph (the guard is not vacuous)", () => {
    const raw = `{error && (\n  <p className="credential-vault__error" role="alert">\n    {error}\n  </p>\n)}`;
    expect(rawFailureParagraphs(raw)).toHaveLength(1);
    expect(rawFailureParagraphs(`<p className="settings-panel__file-error">{e}</p>`)).toHaveLength(
      1
    );
  });

  it("lets a failure line that draws the glyph pass", () => {
    const glyph = `<p className="plugin-update__line plugin-update__line--error">\n  <MEANING_ICONS.failure aria-hidden="true" />\n  failed\n</p>`;
    expect(rawFailureParagraphs(glyph)).toEqual([]);
    expect(rawFailureParagraphs(`<p className="file-editor__error-reason">{r}</p>`)).toEqual([]);
  });

  it("the dialogs of #8616, #8618 and #8629 render their failure through InlineStatus", () => {
    for (const file of [
      "components/Diagnostics/CrashReportViewer.tsx",
      "components/DynamicForm/GenerateSshKeyDialog.tsx",
      "components/DynamicForm/InstallSshKeyDialog.tsx",
      // SharedCredentialDialog's failure line is NewSecretFields' since its
      // rename moved inline (#9688).
      "components/CredentialStorage/NewSecretFields.tsx",
      "components/Settings/CredentialVaultImportDialog.tsx",
      "components/Settings/ConfirmedCommands.tsx",
      "components/Settings/SerialPortSettings.tsx",
      "components/ExportImport/ExportDialog.tsx",
      "components/ExportImport/ImportDialog.tsx",
      "components/Sidebar/OwnerDialog.tsx",
    ]) {
      expect(readFileSync(`${SRC}${file}`, "utf8"), file).toMatch(/<InlineStatus\s+kind="error"/);
    }
  });

  it("a failed plugin index load renders through the danger Callout with Retry (#9847)", () => {
    // A whole load failure with a title, a reason and actions is the shared
    // failure callout (like FileListingError), which draws the failure glyph.
    const catalog = readFileSync(`${SRC}components/Settings/PluginCatalogSettings.tsx`, "utf8");
    expect(catalog).toMatch(/<PluginIndexLoadError\b/);
    const source = readFileSync(`${SRC}components/Settings/PluginIndexLoadError.tsx`, "utf8");
    expect(source).toMatch(/<Callout\s+tone="danger"/);
  });

  it("the sudo prompt shows its failure as the password field's own error", () => {
    const source = readFileSync(`${SRC}components/FileEditor/SudoPromptDialog.tsx`, "utf8");
    expect(source).toMatch(/<SecretField[\s\S]*?\berror=\{/);
  });
});
