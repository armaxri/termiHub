import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { AppSettings } from "@/types/connection";
import type { FontResolution } from "./fontCheck";
import { DEFAULT_FONT_FAMILY } from "@/components/Terminal/terminalDefaults";
import { darkTheme } from "@/themes/dark";
import { lightTheme } from "@/themes/light";
import { AppearanceSettings } from "./AppearanceSettings";
import {
  __resetActiveWorkspaceForTest,
  setActiveWorkspaceLocal,
} from "@/services/workspaceSettings";

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@/themes", async (orig) => ({
  ...(await orig<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  previewTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

/** The resolution the page sees; jsdom has no canvas, so the hook is stubbed. */
let resolution: FontResolution | null = null;
vi.mock("./useFontResolution", () => ({ useFontResolution: () => resolution }));

let container: HTMLDivElement;
let root: Root;

const base: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

function render(settings: AppSettings) {
  act(() => {
    root.render(<AppearanceSettings settings={settings} onChange={vi.fn()} />);
  });
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("AppearanceSettings — font preview and warnings (#6525)", () => {
  beforeEach(() => {
    resolution = null;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    __resetActiveWorkspaceForTest();
  });

  it("previews the default chain at the default size and line height", () => {
    render(base);
    const sample = q("appearance-font-preview")?.querySelector("pre");
    expect(sample?.style.fontFamily).toBe(DEFAULT_FONT_FAMILY.replace(/'/g, '"'));
    expect(sample?.style.fontSize).toBe("14px");
    expect(sample?.style.lineHeight).toBe("1");
  });

  it("previews the typed font, size and line height in the current theme", () => {
    render({ ...base, fontFamily: "Menlo", fontSize: 18, lineHeight: 1.4, theme: "light" });
    const sample = q("appearance-font-preview")?.querySelector("pre");
    expect(sample?.style.fontFamily.startsWith("Menlo, ")).toBe(true);
    expect(sample?.style.fontSize).toBe("18px");
    expect(sample?.style.lineHeight).toBe("1.4");
    const probe = document.createElement("span");
    probe.style.backgroundColor = lightTheme.colors.terminalBg;
    expect(sample?.style.backgroundColor).toBe(probe.style.backgroundColor);
  });

  it("previews a saved line height below 1 as the 1.0 the terminal draws (#7137)", () => {
    render({ ...base, lineHeight: 0.8 });
    const sample = q("appearance-font-preview")?.querySelector("pre");
    expect(sample?.style.lineHeight).toBe("1");
  });

  it("keeps the plain hint when the font is fine", () => {
    resolution = {
      requested: "Menlo",
      effective: "Menlo",
      requestedMissing: false,
      monospace: true,
    };
    render({ ...base, fontFamily: "Menlo" });
    const hint = q("settings-font-family-hint");
    expect(hint?.textContent).toContain("CSS font list");
    expect(hint?.className).not.toContain("warning");
    expect(q("settings-font-family-warning")).toBeNull();
  });

  it("says the font settings reach the terminal and the editor (#8719)", () => {
    resolution = {
      requested: "Menlo",
      effective: "Menlo",
      requestedMissing: false,
      monospace: true,
    };
    render({ ...base, fontFamily: "Menlo" });
    expect(q("settings-font-family-hint")?.textContent).toContain("Terminal and editor font.");
    expect(q("settings-font-size-hint")?.textContent).toMatch(/^Terminal and editor font size/);
    expect(q("settings-line-height-hint")?.textContent).toMatch(/^Terminal and editor line height/);
  });

  it("warns in place that a typed font is not installed and names the fallback", () => {
    resolution = {
      requested: "JetBrains Mono",
      effective: "DejaVuSansM Nerd Font Mono",
      requestedMissing: true,
      monospace: true,
    };
    render({ ...base, fontFamily: "JetBrains Mono" });
    const warning = q("settings-font-family-warning");
    expect(warning?.textContent).toBe(
      "“JetBrains Mono” isn't installed — using “DejaVuSansM Nerd Font Mono”."
    );
    expect(warning?.className).toContain("warning");
    // The CSS font list hint stays visible beside the warning.
    expect(q("settings-font-family-hint")?.textContent).toContain("CSS font list");
  });

  it("warns that a proportional font misaligns columns", () => {
    resolution = {
      requested: "Arial",
      effective: "Arial",
      requestedMissing: false,
      monospace: false,
    };
    render({ ...base, fontFamily: "Arial" });
    expect(q("settings-font-family-hint")?.textContent).toContain(
      "Not a monospace font — columns may not line up."
    );
  });

  it("says a workspace or a connection can override the previewed settings", () => {
    render(base);
    expect(q("appearance-font-preview-caption")?.textContent).toContain(
      "A workspace or a connection can override them."
    );
  });

  it("previews the active workspace's theme and font overrides", () => {
    setActiveWorkspaceLocal({
      id: "ws-1",
      name: "Prod",
      settings: { theme: "light", fontFamily: "Menlo", fontSize: 20 },
    });
    render({ ...base, theme: "dark", fontFamily: "Courier", fontSize: 12 });
    const sample = q("appearance-font-preview")?.querySelector("pre");
    expect(sample?.style.fontFamily.startsWith("Menlo, ")).toBe(true);
    expect(sample?.style.fontSize).toBe("20px");
    const probe = document.createElement("span");
    probe.style.backgroundColor = lightTheme.colors.terminalBg;
    expect(sample?.style.backgroundColor).toBe(probe.style.backgroundColor);
    expect(q("appearance-font-preview-caption")?.textContent).toContain("workspace Prod");
  });

  it("hides the preview when a search shows none of the font fields", () => {
    act(() => {
      root.render(
        <AppearanceSettings settings={base} onChange={vi.fn()} visibleFields={new Set(["theme"])} />
      );
    });
    expect(q("appearance-font-preview")).toBeNull();
  });

  it("puts a colour strip before the selected theme's name", () => {
    render({ ...base, theme: "dark" });
    const trigger = q("appearance-theme-select");
    const strip = trigger?.querySelector('[data-testid="theme-swatch-strip"]');
    expect(strip).not.toBeNull();
    expect(trigger?.textContent).toContain("Dark");
    const first = strip?.querySelector<HTMLElement>(".theme-swatch-strip__chip");
    const probe = document.createElement("span");
    probe.style.backgroundColor = darkTheme.colors.bgPrimary;
    expect(first?.style.backgroundColor).toBe(probe.style.backgroundColor);
  });
});
