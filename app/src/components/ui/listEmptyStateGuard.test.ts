/**
 * Guard for the one empty-list pattern in Settings and the connection editor (#9990).
 *
 * An empty list there renders `ListEmptyState`: the panel look, the title
 * "No <things> yet" without a final period, and an optional one-sentence next
 * step. A plain `EmptyState` in these folders is only for a loading placeholder,
 * a search with no matches (`announce`), or one of the listed states that are
 * not an empty list.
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
];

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

  it("finds a title through the catalog and catches a wrong one", () => {
    expect(titleOf('title={t("automation.empty.title")}')).toBe("No automations yet");
    expect(TITLE_FORM.test("No custom mappings configured.")).toBe(false);
    expect(TITLE_FORM.test("No custom rules yet. Add one.")).toBe(false);
  });
});
