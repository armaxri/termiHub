/**
 * #7893: every select and switch on the Terminal page shows "Default" at its
 * default and "Reset to default" once changed; reset stores "unset".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { resolveAgainst } from "@/test/settingsUpdate";
import { createRoot, Root } from "react-dom/client";
import { AppSettings } from "@/types/connection";
import { TerminalSettings } from "./TerminalSettings";
import { defaultHighlightingConfig } from "@/services/syntaxHighlightingConfig";

vi.mock("@/utils/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/platform")>();
  return { ...actual, getPlatform: vi.fn(() => "macos") };
});

vi.mock("@/themes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/themes")>();
  return { ...actual, applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) };
});

const BASE: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

let container: HTMLDivElement;
let root: Root;

function renderWith(settings: AppSettings) {
  const onChange = vi.fn();
  act(() =>
    root.render(
      <TerminalSettings settings={settings} onChange={resolveAgainst(settings, onChange)} />
    )
  );
  return onChange;
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** Each setting: its control test id, a changed value, and the stored key. */
const CASES: [string, keyof AppSettings, unknown][] = [
  ["settings-cursor-style", "cursorStyle", "bar"],
  ["settings-cursor-blink", "cursorBlink", false],
  ["settings-line-ending", "defaultLineEnding", "lf"],
  ["settings-right-click-behavior", "rightClickBehavior", "quickAction"],
  ["settings-copy-on-select", "copyOnSelect", true],
  ["settings-middle-click-paste", "middleClickPaste", true],
  ["settings-terminal-inline-images", "terminalInlineImages", false],
  ["settings-terminal-combine-emoji", "combineEmoji", true],
  ["settings-terminal-command-decorations", "terminalCommandDecorations", false],
  ["settings-default-shell-integration", "defaultShellIntegration", true],
];

describe("TerminalSettings default markers (#7893)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each(CASES)("%s shows Default when unset", (id) => {
    renderWith(BASE);
    expect(q(`${id}-default`)?.textContent).toBe("Default");
    expect(q(`${id}-reset`)).toBeNull();
  });

  it.each(CASES)("%s offers Reset once changed, and reset unsets it", (id, key, changed) => {
    const onChange = renderWith({ ...BASE, [key]: changed });
    expect(q(`${id}-default`)).toBeNull();
    act(() => q(`${id}-reset`)!.click());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0][key]).toBeUndefined();
  });

  it("resets syntax highlighting to its default (off) and keeps its rules", () => {
    renderWith(BASE);
    expect(q("settings-syntax-highlighting-enabled-default")).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    const config = { ...defaultHighlightingConfig(), enabled: true };
    const onChange = renderWith({ ...BASE, syntaxHighlighting: config });
    act(() => q("settings-syntax-highlighting-enabled-reset")!.click());
    expect(onChange.mock.calls[0][0].syntaxHighlighting).toEqual({ ...config, enabled: false });
  });

  it("treats a value stored equal to its default as the default", () => {
    renderWith({ ...BASE, cursorStyle: "block", cursorBlink: true });
    expect(q("settings-cursor-style-default")).not.toBeNull();
    expect(q("settings-cursor-blink-default")).not.toBeNull();
  });
});
