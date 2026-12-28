/**
 * The three shortcut lists agree (#9774): the shortcuts overlay, Settings ▸
 * Keyboard and the HTML cheat sheet show the same groups and the same row
 * names, scope hints and "Changed" marks for one set of shortcuts. And there
 * is one category label map: a second one fails here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { KeyboardSettings } from "@/components/Settings/KeyboardSettings";
import { buildCheatSheetHtml } from "@/utils/cheatSheetPdf";
import { ShortcutsOverlay } from "./ShortcutsOverlay";

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

/** What a list shows: its group labels and, per row, name · hint · changed. */
interface ListView {
  groups: string[];
  rows: string[];
}

const text = (el: Element | null | undefined) => el?.textContent?.trim() ?? "";
const row = (name: string, hint: string, changed: boolean) =>
  `${name} · ${hint} · ${changed ? "Changed" : ""}`;

function overlayView(): ListView {
  const groups = Array.from(
    document.querySelectorAll(
      ".shortcut-group__header:not([data-testid='shortcuts-local-keys-group']) th"
    ),
    text
  );
  const rows = Array.from(document.querySelectorAll('[data-testid^="shortcut-row-"]'), (tr) =>
    row(
      text(tr.querySelector(".shortcut-row__name")),
      text(tr.querySelector(".shortcut-row__scope")),
      tr.querySelector(".shortcut-row__changed") !== null
    )
  );
  return { groups, rows };
}

/** Settings lists one row per key: a two-key action's rows read as one. */
function settingsView(): ListView {
  const groups = Array.from(container.querySelectorAll(".shortcut-group__label"), text);
  const rows: string[] = [];
  let lastName = "";
  for (const tr of container.querySelectorAll("[data-testid^='keybinding-row-']")) {
    const name = text(tr.querySelector(".shortcut-row__name"));
    if (name === lastName) continue;
    lastName = name;
    rows.push(name);
  }
  return { groups, rows };
}

function cheatSheetView(): ListView {
  const doc = new DOMParser().parseFromString(buildCheatSheetHtml(), "text/html");
  const groups = Array.from(doc.querySelectorAll(".group h3"), text);
  const rows = Array.from(doc.querySelectorAll("td.action"), (td) => {
    const name = Array.from(td.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent)
      .join("")
      .trim();
    return row(name, text(td.querySelector(".scope")), td.querySelector(".changed") !== null);
  });
  return { groups, rows };
}

describe("the overlay, Settings ▸ Keyboard and the cheat sheet agree (#9774)", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WINDOWS);
    setOverride("toggle-sidebar", { key: "y", ctrl: true, shift: true });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
    vi.restoreAllMocks();
  });

  it("show the same groups, names, scope hints and Changed marks", async () => {
    await act(async () => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const overlay = overlayView();
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <KeyboardSettings />
        </TooltipProvider>
      );
    });
    const settings = settingsView();
    const sheet = cheatSheetView();

    expect(overlay.groups.length).toBeGreaterThan(3);
    expect(sheet.groups).toEqual(overlay.groups);
    expect(sheet.rows).toEqual(overlay.rows);
    // Settings lists every action; the overlay and the sheet only those with
    // a key (#9775), in the same groups and order.
    expect(settings.groups.filter((g) => overlay.groups.includes(g))).toEqual(overlay.groups);
    const overlayNames = overlay.rows.map((r) => r.split(" · ")[0]);
    expect(settings.rows.filter((name) => overlayNames.includes(name))).toEqual(overlayNames);
    expect(settings.rows.length).toBeGreaterThan(overlayNames.length);
    expect(overlay.rows).toContain(row("Toggle sidebar", "", true));
    expect(overlay.rows).toContain(row("Find in terminal", "Terminal tabs", false));
  });

  it("Settings rows show the overlay's scope hint and Changed badge", async () => {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <KeyboardSettings />
        </TooltipProvider>
      );
    });
    const hint = container.querySelector('[data-testid="keybinding-scope-hint-find-in-terminal"]');
    expect(text(hint)).toBe("Terminal tabs");
    expect(text(container.querySelector('[data-testid="keybinding-changed-toggle-sidebar"]'))).toBe(
      "Changed"
    );
  });

  it("the overlay marks a changed shortcut with the shared Badge", async () => {
    await act(async () => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const badge = document.querySelector('[data-testid="shortcut-changed-toggle-sidebar"]');
    expect(text(badge)).toBe("Changed");
    expect(badge?.className).toContain("ui-badge");
    expect(document.querySelector('[data-testid="shortcut-changed-new-terminal"]')).toBeNull();
  });
});

/** The table structure a list draws: tables, header cells, group rows (#9787). */
function tableShape(scope: ParentNode) {
  const tables = Array.from(scope.querySelectorAll("table"));
  const table = tables[0];
  return {
    tables: tables.length,
    tableClass: table?.classList.contains("shortcut-table") ?? false,
    theads: table?.querySelectorAll("thead").length ?? 0,
    columnHeadersScoped: Array.from(table?.querySelectorAll("thead th") ?? []).every(
      (th) => th.getAttribute("scope") === "col"
    ),
    groupBodies: table?.querySelectorAll("tbody.shortcut-group").length ?? 0,
    groupHeaders: Array.from(table?.querySelectorAll("tbody.shortcut-group") ?? []).map((body) => {
      const first = body.firstElementChild;
      const th = first?.querySelector("th");
      return {
        rowClass: first?.className,
        scope: th?.getAttribute("scope"),
        colSpanAll: Number(th?.getAttribute("colspan")) === (table?.rows[0]?.cells.length ?? -1),
        cellClass: th?.className,
      };
    }),
  };
}

describe("the overlay and Settings ▸ Keyboard draw one table the same way (#9787)", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WINDOWS);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearOverrides();
    vi.restoreAllMocks();
  });

  it("one table, one header row, a group-header row heading each group", async () => {
    await act(async () => {
      root.render(<ShortcutsOverlay open={true} onOpenChange={vi.fn()} />);
    });
    const overlay = tableShape(document.querySelector('[data-testid="shortcuts-overlay"]')!);
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <KeyboardSettings />
        </TooltipProvider>
      );
    });
    const settings = tableShape(
      container.querySelector('[data-testid="keyboard-settings-groups"]')!
    );

    for (const shape of [overlay, settings]) {
      expect(shape.tables).toBe(1);
      expect(shape.tableClass).toBe(true);
      expect(shape.theads).toBe(1);
      expect(shape.columnHeadersScoped).toBe(true);
      expect(shape.groupBodies).toBeGreaterThan(3);
      for (const header of shape.groupHeaders) {
        expect(header.scope).toBe("rowgroup");
        expect(header.colSpanAll).toBe(true);
      }
    }
    // The same header row component: the same classes on both surfaces.
    expect(settings.groupHeaders[0]).toEqual(overlay.groupHeaders[0]);
  });

  it("Settings keeps the group-title test ids on the header cells", async () => {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <KeyboardSettings />
        </TooltipProvider>
      );
    });
    const title = container.querySelector('[data-testid="keyboard-settings-group-title-general"]');
    expect(title?.tagName).toBe("TH");
    expect(text(title)).toBe("General");
  });
});

/** `app/src/`, from the repo root vitest runs in (jsdom has no file URL). */
const SRC = "app/src/";

/** Every non-test .ts / .tsx source under `dir` (relative to `src/`). */
function sources(dir: string): string[] {
  return readdirSync(`${SRC}${dir}`).flatMap((name) => {
    const rel = `${dir}/${name}`;
    if (statSync(`${SRC}${rel}`).isDirectory()) return sources(rel);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [rel] : [];
  });
}

describe("one shortcut category label map (#9774)", () => {
  it("names the groups only in shortcutCategories.ts", () => {
    const files = ["components", "utils", "services", "hooks", "store"].flatMap(sources);
    expect(files).toContain("utils/cheatSheetPdf.ts");
    const offenders = files.filter(
      (file) =>
        !file.endsWith("/shortcutCategories.ts") &&
        /["']?tab-groups["']?\s*:\s*["'`]/.test(readFileSync(`${SRC}${file}`, "utf8"))
    );
    expect(offenders).toEqual([]);
  });
});
