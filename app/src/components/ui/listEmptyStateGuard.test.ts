/**
 * Guard for the one empty-list pattern in Settings and the connection editor (#9990).
 *
 * An empty list there renders `ListEmptyState`: the panel look, the title
 * "No <things> yet" without a final period, and an optional one-sentence next
 * step. A plain `EmptyState` in these folders is only for a loading placeholder,
 * a search with no matches (`announce`), or one of the listed states that are
 * not an empty list.
 *
 * An empty list written as plain text slips past a check that only looks at
 * `EmptyState`, so a second rule looks for the two shapes that give one away
 * (#10022): an element other than these components carrying a `*-empty` test
 * id, and the empty branch of a list render (`….length === 0 ? (` or `&& (`)
 * that opens with a plain `<p>`. Both are narrow on purpose: a description or
 * a count line is neither, so they do not fire on ordinary copy.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";
import { t, type MessageId } from "@/i18n/catalog";
import { EXTERNAL_FILES_EMPTY_TEXT } from "@/components/Settings/ExternalFileList";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The folders whose empty lists must use `ListEmptyState`. */
const SCOPES = ["components/Settings", "components/ConnectionEditor"];

/** The empty lists of Settings and the connection editor, by file. */
const LIST_SITES = [
  "components/Settings/ExternalFileList.tsx",
  "components/Settings/FileTypeSettings.tsx",
  "components/Settings/CustomGrammarsSettings.tsx",
  "components/Settings/LanguagePackagesSettings.tsx",
  "components/Settings/NativePluginGateSettings.tsx",
  "components/Settings/PluginSettingsSection.tsx",
  "components/Settings/PluginCatalogSettings.tsx",
  "components/Settings/TrustedIdentityList.tsx",
  "components/Settings/TrustedPublishersSettings.tsx",
  "components/Settings/SyntaxHighlightingSettings.tsx",
  "components/ConnectionEditor/ConnectionTerminalSettings.tsx",
  "components/ConnectionEditor/ConnectionPortForwardingSection.tsx",
  "components/Settings/AllowedPrograms.tsx",
  "components/Settings/SavedConnectionSecretsSettings.tsx",
  "components/Settings/ImportedWorkspaceConfirmations.tsx",
  "components/Settings/SharedCredentialsSettings.tsx",
  "components/Settings/ShellIntegrationSettings.tsx",
];

/**
 * Plain-text empty states in scope that are not an empty list, by file and a
 * snippet of the element, with the reason. Empty today: every plain `*-empty`
 * element in scope was an empty list.
 */
const PLAIN_NOT_A_LIST: { file: string; marker: string; why: string }[] = [];

/**
 * Plain `EmptyState`s in scope that are not an empty list, by file and a
 * snippet of their props, with the reason.
 */
const NOT_A_LIST: { file: string; marker: string; why: string }[] = [
  {
    file: "components/Settings/LockedStoreState.tsx",
    marker: "lockedStoreTitle",
    why: "a store a newer termiHub saved is hidden, not empty",
  },
  {
    file: "components/Settings/SettingsNoResults.tsx",
    marker: "settingsNoResultsTitle",
    why: "the settings search found nothing",
  },
  {
    file: "components/Settings/ThirdPartyNoticesDialog.tsx",
    marker: "third-party-notices-unavailable",
    why: "a build without bundled notices",
  },
  {
    file: "components/ConnectionEditor/SshConfigHostPicker.tsx",
    marker: "every file it pulls in with Include",
    why: "an import read a file that names no hosts; nothing is listed or added here",
  },
  {
    file: "components/Settings/PluginSettingsSection.tsx",
    marker: "Installed plugins have no settings",
    why: "plugins are installed; none declares settings",
  },
];

/**
 * `ListEmptyState`s whose title is passed in rather than written at the site,
 * with where the titles come from.
 */
const FORWARDED_TITLES: Record<string, string> = {
  "components/Settings/ExternalFileList.tsx": "title={EXTERNAL_FILES_EMPTY_TEXT}",
  "components/Settings/TrustedIdentityList.tsx": "title={copy.emptyTitle}",
};

const TITLE_FORM = /^No .+ yet$/;

function collectTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectTsx(full));
    else if (entry.endsWith(".tsx") && !entry.includes(".test.")) out.push(full);
  }
  return out;
}

/** Each `<Tag …/>` element's props source in a file. */
function usages(source: string, tag: string): string[] {
  const found: string[] = [];
  const open = new RegExp(`<${tag}\\b`, "g");
  let match: RegExpExecArray | null;
  while ((match = open.exec(source))) {
    // The element ends at the first "/>" at brace depth 0.
    let depth = 0;
    let end = source.length;
    for (let i = match.index; i < source.length; i++) {
      const c = source[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (depth === 0 && c === "/" && source[i + 1] === ">") {
        end = i;
        break;
      }
    }
    found.push(source.slice(match.index, end));
  }
  return found;
}

/** The literal title of one usage, resolving a `t("key")` title. */
function titleOf(props: string): string | null {
  const literal = /\btitle="([^"]*)"/.exec(props);
  if (literal) return literal[1];
  const keyed = /\btitle=\{t\("([^"]+)"\)\}/.exec(props);
  if (keyed) return t(keyed[1] as MessageId);
  return null;
}

/**
 * Empty lists written as plain text in a file: each offending element's
 * opening tag. Two shapes count, both reliable signs of an empty list:
 *
 * - a plain element (`p`, `div`, `span`, `li`) whose test id ends in `-empty`;
 * - the empty branch of a list render, `<x>.length === 0 ? (` or `&& (`
 *   (also `total`, `count` or `size === 0`), whose first element is a `<p>`.
 *
 * `ListEmptyState` and `EmptyState` carry `-empty` test ids too; they are
 * components, not plain elements, so they never match.
 */
function plainEmptyLists(source: string): string[] {
  const found = new Set<string>();
  const openTag = /<(p|div|span|li)\b[^>]*>/g;
  for (const m of source.matchAll(openTag)) {
    if (/\bdata-testid="[^"]*-empty"/.test(m[0])) found.add(m[0]);
  }
  const emptyBranch = /\b(?:length|total|count|size)\s*===\s*0\s*(?:\?|&&)\s*\(\s*(<p\b[^>]*>)/g;
  for (const m of source.matchAll(emptyBranch)) found.add(m[1]);
  return [...found];
}

function scopedFiles(): string[] {
  return SCOPES.flatMap((scope) => collectTsx(join(SRC_DIR, scope)));
}

describe("empty lists in Settings and editors share one pattern (#9990)", () => {
  it("each listed empty list renders ListEmptyState", () => {
    for (const file of LIST_SITES) {
      const source = readFileSync(join(SRC_DIR, file), "utf8");
      expect(usages(source, "ListEmptyState").length, file).toBeGreaterThan(0);
    }
  });

  it("every ListEmptyState title reads 'No … yet' without a final period", () => {
    const problems: string[] = [];
    for (const file of scopedFiles()) {
      const where = relative(SRC_DIR, file).split(sep).join("/");
      for (const props of usages(readFileSync(file, "utf8"), "ListEmptyState")) {
        const forwarded = FORWARDED_TITLES[where];
        if (forwarded && props.includes(forwarded)) continue;
        const title = titleOf(props);
        if (title === null) problems.push(`${where}: title is not a literal or t("key")`);
        else if (!TITLE_FORM.test(title)) problems.push(`${where}: title "${title}"`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("forwarded titles read 'No … yet' too", () => {
    const titles = [EXTERNAL_FILES_EMPTY_TEXT];
    for (const file of scopedFiles()) {
      for (const m of readFileSync(file, "utf8").matchAll(/\bemptyTitle:\s*"([^"]*)"/g)) {
        titles.push(m[1]);
      }
    }
    expect(titles.length).toBeGreaterThanOrEqual(3);
    expect(titles.filter((title) => !TITLE_FORM.test(title))).toEqual([]);
  });

  it("a plain EmptyState in scope is a loading or no-match state, or a listed non-list", () => {
    const problems: string[] = [];
    for (const file of scopedFiles()) {
      const where = relative(SRC_DIR, file).split(sep).join("/");
      for (const props of usages(readFileSync(file, "utf8"), "EmptyState")) {
        if (/\bloading\b/.test(props) || /\bannounce\b/.test(props)) continue;
        if (NOT_A_LIST.some((entry) => entry.file === where && props.includes(entry.marker))) {
          continue;
        }
        problems.push(`${where}: ${props.split("\n").slice(0, 3).join(" ").trim()}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("no empty list in scope is a plain paragraph (#10022)", () => {
    const problems: string[] = [];
    for (const file of scopedFiles()) {
      const where = relative(SRC_DIR, file).split(sep).join("/");
      for (const tag of plainEmptyLists(readFileSync(file, "utf8"))) {
        if (PLAIN_NOT_A_LIST.some((entry) => entry.file === where && tag.includes(entry.marker))) {
          continue;
        }
        problems.push(`${where}: ${tag}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("the plain-paragraph rule catches both shapes and spares the components", () => {
    expect(
      plainEmptyLists('<p className="x" data-testid="things-empty">No things.</p>')
    ).toHaveLength(1);
    expect(
      plainEmptyLists('{things.length === 0 ? (\n  <p className="x">None.</p>\n) : null}')
    ).toHaveLength(1);
    expect(plainEmptyLists("{total === 0 && (\n  <p>None.</p>\n)}")).toHaveLength(1);
    expect(
      plainEmptyLists(
        '{things.length === 0 ? (\n  <ListEmptyState title="No things yet" data-testid="things-empty" />\n) : null}'
      )
    ).toEqual([]);
    expect(plainEmptyLists('<EmptyState loading data-testid="things-empty" />')).toEqual([]);
    expect(plainEmptyLists('<p className="x" data-testid="things-count">3 things</p>')).toEqual([]);
  });

  it("finds a title through the catalog and catches a wrong one", () => {
    expect(titleOf('title={t("automation.empty.title")}')).toBe("No automations yet");
    expect(TITLE_FORM.test("No custom mappings configured.")).toBe(false);
    expect(TITLE_FORM.test("No custom rules yet. Add one.")).toBe(false);
  });
});
