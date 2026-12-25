/**
 * Guard: an empty state never reads its buttons out (#8591).
 *
 * `EmptyState` is silent by default; a caller opts in with `announce` for a
 * state that is the result of something the user did (a search or filter with
 * no matches, a failed load). The opt-in announces the title and description
 * only. This guard rejects:
 *  - any rendered empty state whose live region contains a button or a link,
 *    across every variant, with and without actions;
 *  - the shared no-results block (`SidebarNoResults`) going silent, or the
 *    shared first-use block (`SidebarEmptyState`) becoming a live region;
 *  - a call site that hands `EmptyState` a raw `role`/`aria-live`, or that
 *    announces a persistent `card` or `sidebar` empty.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative } from "path";
import { fileURLToPath } from "url";
import { Puzzle } from "lucide-react";
import { EmptyState, type EmptyStateVariant } from "./EmptyState";
import { SidebarEmptyState } from "./SidebarEmptyState";
import { SidebarNoResults } from "./SidebarNoResults";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LIVE = "[role='status'], [role='alert'], [aria-live]";

/** Every live region in `root` that holds something the user can operate. */
function liveRegionsWithControls(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(LIVE)).filter(
    (region) => region.querySelector("button, a[href], input, select, textarea, [tabindex]") != null
  );
}

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("empty states never announce their actions (#8591)", () => {
  const variants: EmptyStateVariant[] = ["inline", "panel", "card", "sidebar"];
  const modes = [false, true, "alert"] as const;

  it("the helper rejects a live region that holds a button", () => {
    render(
      <div role="status">
        No matches <button>Clear search</button>
      </div>
    );
    expect(liveRegionsWithControls(container)).toHaveLength(1);
  });

  for (const variant of variants) {
    for (const announce of modes) {
      it(`${variant}, announce=${String(announce)}: no live region holds a control`, () => {
        render(
          <EmptyState
            variant={variant}
            announce={announce}
            title="Nothing matches"
            description="Try other words."
            action={
              <>
                <button>Clear search</button>
                <a href="#x">Help</a>
              </>
            }
          />
        );
        expect(liveRegionsWithControls(container)).toEqual([]);
        expect(container.querySelectorAll(LIVE)).toHaveLength(announce ? 1 : 0);
        if (announce) {
          expect(container.querySelector(LIVE)!.textContent).toBe(
            "Nothing matchesTry other words."
          );
        }
      });
    }
  }

  it("the shared sidebar no-results block still announces, without its button", () => {
    render(<SidebarNoResults things="connections" query="zzz" onClear={() => {}} />);
    const live = container.querySelectorAll<HTMLElement>(LIVE);
    expect(live).toHaveLength(1);
    expect(live[0].textContent).toContain("zzz");
    expect(liveRegionsWithControls(container)).toEqual([]);
    expect(container.querySelector("button")).not.toBeNull();
  });

  it("the shared sidebar first-use block is not a live region", () => {
    render(
      <SidebarEmptyState
        icon={Puzzle}
        title="No things yet"
        purpose="Things do stuff."
        primaryAction={{ label: "New thing", onClick: () => {} }}
      />
    );
    expect(container.querySelectorAll(LIVE)).toHaveLength(0);
  });
});

function collectTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectTsx(full));
    else if (entry.endsWith(".tsx") && !entry.includes(".test.")) out.push(full);
  }
  return out;
}

/** Each `<EmptyState …>` element's own props source in a file. */
function usages(source: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(/<EmptyState\b/g)) {
    let depth = 0;
    let end = source.length;
    for (let i = m.index!; i < source.length; i++) {
      const c = source[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (depth === 0 && c === ">") {
        end = i;
        break;
      }
    }
    found.push(source.slice(m.index!, end));
  }
  return found;
}

/** Drops nested `{…}` expressions so only the element's own props remain. */
function ownProps(tag: string): string {
  let out = "";
  let depth = 0;
  for (const c of tag) {
    if (c === "{") depth++;
    if (depth === 0) out += c;
    if (c === "}") depth--;
  }
  return out;
}

describe("EmptyState call sites opt in, and only for transient states (#8591)", () => {
  const files = collectTsx(SRC_DIR);
  const tags = files.flatMap((file) =>
    usages(readFileSync(file, "utf8")).map((tag) => ({
      where: relative(SRC_DIR, file),
      props: ownProps(tag),
    }))
  );

  it("finds the call sites", () => {
    expect(tags.length).toBeGreaterThan(40);
  });

  it("no call site hands EmptyState a raw role or aria-live", () => {
    const offenders = tags
      .filter(({ props }) => /\s(role|aria-live)=/.test(props))
      .map(({ where }) => where);
    expect(offenders, "Use `announce` instead of a role:\n" + offenders.join("\n")).toEqual([]);
  });

  it("no persistent card or sidebar empty announces", () => {
    const offenders = tags
      .filter(({ props }) => /\bvariant="(card|sidebar)"/.test(props) && /\sannounce\b/.test(props))
      .map(({ where }) => where);
    expect(offenders, "Persistent empties stay silent:\n" + offenders.join("\n")).toEqual([]);
  });
});
