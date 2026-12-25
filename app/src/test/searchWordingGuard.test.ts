// @vitest-environment node
/**
 * One search wording everywhere (#8578, docs/design-system.md ▸ "Search
 * wording"). Every search field says "Search <things>", every no-results line
 * says `No <things> match “<query>”.` and every count says "3 matches" (a find
 * bar's place: "2 of 7"). The words come from `utils/searchHighlight.ts`
 * (`searchPlaceholder`, `noResultsLabel`, `matchCountLabel`,
 * `matchPositionLabel`) and their catalog keys, or from `SidebarSearch` and
 * `SidebarNoResults`, which use them. A placeholder or no-results line written
 * by hand again fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  matchCountLabel,
  matchPositionLabel,
  noResultsLabel,
  searchPlaceholder,
} from "@/utils/searchHighlight";

const SRC = fileURLToPath(new URL("..", import.meta.url));

/** Where the wording itself lives. */
const OWNERS = new Set(["i18n/catalog.ts", "utils/searchHighlight.ts"]);

function collect(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== "test" && entry !== "generated") out.push(...collect(full));
    } else if (
      /\.tsx?$/.test(entry) &&
      !/\.(test|spec)\./.test(entry) &&
      !entry.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

/** The source without its comments, so a comment may quote the old words. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const FILES = collect(SRC)
  .map((full) => ({ file: relative(SRC, full).split("\\").join("/"), full }))
  .filter(({ file }) => !OWNERS.has(file))
  .map(({ file, full }) => ({ file, source: code(readFileSync(full, "utf8")) }));

/** A placeholder written as a literal that searches, finds or filters. */
const LITERAL_SEARCH_PLACEHOLDER = /placeholder\s*[=:]\s*\{?\s*["'`][^"'`]*\b(search|find|filter)/i;

/** The old no-results forms, and the count words, written by hand. */
const HAND_WRITTEN_NO_RESULTS = [
  /["'`>][^"'`<]*\bNo (matching|results)\b/,
  /["'`>][^"'`<]*\bNothing matches\b/,
  /\bmatch(es)? (your search|the filter|this filter)\b/,
  /["'`>]\s*No [a-z ]+ match(es)? “/,
  /["'`]No matches["'`]/,
  /["'`]\$\{[^}]+\}\/\$\{[^}]+\}["'`].*result/i,
];

describe("one search wording (#8578)", () => {
  it("finds the sources it guards", () => {
    expect(FILES.length).toBeGreaterThan(200);
    expect(FILES.some(({ file }) => file === "components/ui/SidebarSearch.tsx")).toBe(true);
  });

  it("no search field writes its own placeholder", () => {
    const offenders = FILES.filter(({ source }) => LITERAL_SEARCH_PLACEHOLDER.test(source)).map(
      ({ file, source }) => `${file}: ${LITERAL_SEARCH_PLACEHOLDER.exec(source)?.[0]}`
    );
    expect(offenders).toEqual([]);
  });

  it("every SearchInput takes its placeholder from searchPlaceholder", () => {
    const offenders: string[] = [];
    for (const { file, source } of FILES) {
      for (const match of source.matchAll(/<(SearchInput|EmojiPicker\.Search)\b[\s\S]*?\/>/g)) {
        const placeholder = /placeholder=\{([^}]*)\}/.exec(match[0])?.[1] ?? null;
        const shared =
          placeholder !== null &&
          (placeholder.startsWith("searchPlaceholder(") ||
            new RegExp(`\\b${placeholder}\\s*=\\s*searchPlaceholder\\(`).test(source));
        if (!shared) offenders.push(`${file}: ${placeholder ?? "no placeholder"}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no view writes its own no-results line or count", () => {
    const offenders: string[] = [];
    for (const { file, source } of FILES) {
      for (const pattern of HAND_WRITTEN_NO_RESULTS) {
        const hit = pattern.exec(source);
        if (hit) offenders.push(`${file}: ${hit[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("says each part one way", () => {
    expect(searchPlaceholder("tabs")).toBe("Search tabs");
    expect(noResultsLabel("tabs", "  web ")).toBe("No tabs match “web”.");
    expect(matchCountLabel(0)).toBe("No matches");
    expect(matchCountLabel(1)).toBe("1 match");
    expect(matchCountLabel(6)).toBe("6 matches");
    expect(matchPositionLabel(2, 7)).toBe("2 of 7");
    expect(matchPositionLabel(0, 0)).toBe("No matches");
  });
});
