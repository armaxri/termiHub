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
      ".shortcuts-overlay__group-row:not([data-testid='shortcuts-local-keys-group']) td"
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
  const groups = Array.from(container.querySelectorAll(".keyboard-settings__group-title"), text);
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
    expect(settings.groups).toEqual(overlay.groups);
    expect(sheet.groups).toEqual(overlay.groups);

    expect(sheet.rows).toEqual(overlay.rows);
    expect(settings.rows).toEqual(overlay.rows.map((r) => r.split(" · ")[0]));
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
