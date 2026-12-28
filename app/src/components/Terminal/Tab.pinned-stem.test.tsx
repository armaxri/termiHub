/**
 * Crowded pinned tabs tell themselves apart (#8364).
 *
 * A pinned group that goes icon-only used to draw every pinned terminal as the
 * same `>_ ●`. Each pinned tab now carries a short stem of its name, shown only
 * while the group is compact, and its tooltip names it in full with its state
 * and how to unpin it. jsdom does not lay out, so the compact-only display is
 * pinned on the stylesheet; the stems and tooltips are checked on the DOM.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { Tab, pinnedTabHint } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab } from "@/types/terminal";
import { getActionAccelerator } from "@/services/keybindings";

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tabBarCss = readFileSync(join(SRC_DIR, "components/Terminal/TabBar.css"), "utf8");

function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `rule ${selector} exists`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

function makeTab(id: string, title: string, overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: false,
    pinned: true,
    ...overrides,
  };
}

let root: Root | null = null;

function renderStrip(tabs: TerminalTab[], status?: "connected") {
  const titles = tabs.map((t) => t.title);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => {
    root!.render(
      <TooltipProvider delayDuration={0}>
        <div className="tab-bar__pinned tab-bar__pinned--compact">
          {tabs.map((tab, i) => (
            <Tab
              key={tab.id}
              tab={tab}
              onActivate={() => {}}
              onClose={() => {}}
              status={status}
              otherTitles={titles.filter((_, j) => j !== i).join("\n")}
            />
          ))}
        </div>
      </TooltipProvider>
    );
  });
}

const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("crowded pinned tabs (#8364)", () => {
  it("each pinned tab carries a distinct stem of its name", () => {
    const names = ["api", "build", "db-primary", "db-replica", "pinned-1", "pinned-2"];
    renderStrip(names.map((title, i) => makeTab(`t${i}`, title)));
    const stems = names.map((_, i) => q(`tab-stem-t${i}`)?.textContent);
    expect(stems).toEqual(["api", "bui", "db…pr", "db…re", "pin…1", "pin…2"]);
    expect(new Set(stems).size).toBe(names.length);
  });

  it("keeps the stem out of the accessible name: the title says it in full", () => {
    renderStrip([makeTab("t0", "db-primary"), makeTab("t1", "db-replica")]);
    expect(q("tab-stem-t0")!.getAttribute("aria-hidden")).toBe("true");
    expect(q("tab-t0")!.textContent).toContain("db-primary");
  });

  it("an unpinned tab has no stem", () => {
    renderStrip([makeTab("t0", "api", { pinned: false })]);
    expect(q("tab-stem-t0")).toBeNull();
  });

  it("shows the stem only while the pinned group is compact", () => {
    expect(ruleBody(tabBarCss, ".tab__stem")).toMatch(/display:\s*none/);
    expect(ruleBody(tabBarCss, ".tab-bar__pinned--compact .tab__stem")).toMatch(
      /display:\s*inline/
    );
  });

  it("the tooltip names the tab in full, its state and how to unpin it", () => {
    renderStrip([makeTab("t0", "db-primary"), makeTab("t1", "db-replica")], "connected");
    const accelerator = getActionAccelerator("toggle-pin-tab");
    expect(accelerator).toBeTruthy();
    expect(q("tab-t0")!.getAttribute("data-tooltip")).toBe(
      `db-primary\nConnected\nPinned. Unpin from the tab menu (${accelerator})`
    );
  });

  it("the pin says how to unpin, with the shortcut", () => {
    expect(pinnedTabHint()).toBe(
      `Pinned. Unpin from the tab menu (${getActionAccelerator("toggle-pin-tab")})`
    );
  });
});
