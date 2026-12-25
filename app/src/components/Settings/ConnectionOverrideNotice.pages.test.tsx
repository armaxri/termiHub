/**
 * #7894: Settings ▸ Appearance and Settings ▸ Terminal say which settings
 * saved connections keep their own value for.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { AppSettings, SavedConnection } from "@/types/connection";
import { AppearanceSettings } from "./AppearanceSettings";
import { TerminalSettings } from "./TerminalSettings";
import { setConnectionsViewForTest } from "@/store/connectionsBridge";

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@/themes", async (orig) => ({
  ...(await orig<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  previewTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));
vi.mock("./useFontResolution", () => ({ useFontResolution: () => null }));

const BASE: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

/** A connection that sets every terminal option Settings also has. */
const CUSTOM = {
  id: "c1",
  name: "Prod DB",
  config: { type: "local", config: {} },
  folderId: null,
  terminalOptions: {
    fontFamily: "Menlo",
    fontSize: 18,
    lineHeight: 1.4,
    scrollbackBuffer: 5000,
    cursorStyle: "bar",
    cursorBlink: false,
    lineEnding: "crlf",
    horizontalScrolling: true,
  },
} as SavedConnection;

let container: HTMLDivElement;
let root: Root;

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setConnectionsViewForTest({ folders: [], connections: [] });
});

describe("connection override notices on the Settings pages (#7894)", () => {
  it("shows none while no connection sets its own value", () => {
    setConnectionsViewForTest({ folders: [], connections: [] });
    act(() => root.render(<AppearanceSettings settings={BASE} onChange={vi.fn()} />));
    expect(container.querySelector('[data-testid^="connection-override-"]')).toBeNull();
  });

  it("flags font family and font size on Appearance", () => {
    setConnectionsViewForTest({ folders: [], connections: [CUSTOM] });
    act(() => root.render(<AppearanceSettings settings={BASE} onChange={vi.fn()} />));
    expect(q("connection-override-fontFamily")?.textContent).toContain(
      "1 connection uses its own font family"
    );
    expect(q("connection-override-fontSize")?.textContent).toContain(
      "1 connection uses its own font size"
    );
  });

  it("flags line height on Appearance (#8720)", () => {
    setConnectionsViewForTest({ folders: [], connections: [CUSTOM] });
    act(() => root.render(<AppearanceSettings settings={BASE} onChange={vi.fn()} />));
    expect(q("connection-override-lineHeight")?.textContent).toContain(
      "1 connection uses its own line height"
    );
  });

  it("flags scrollback, cursor, line ending and horizontal scrolling on Terminal", () => {
    setConnectionsViewForTest({ folders: [], connections: [CUSTOM] });
    act(() => root.render(<TerminalSettings settings={BASE} onChange={vi.fn()} />));
    for (const key of [
      "scrollbackBuffer",
      "cursorStyle",
      "cursorBlink",
      "lineEnding",
      "horizontalScrolling",
    ]) {
      expect(q(`connection-override-${key}`), key).not.toBeNull();
    }
  });

  /**
   * #8408: each note sits inside its own setting's field, after the hint, so
   * it never reads as part of the field above it.
   */
  it.each([
    ["Appearance", "fontFamily", "Font family"],
    ["Appearance", "fontSize", "Font size"],
    ["Appearance", "lineHeight", "Line height"],
    ["Terminal", "horizontalScrolling", "Default horizontal scrolling"],
    ["Terminal", "scrollbackBuffer", "Scrollback buffer"],
    ["Terminal", "cursorStyle", "Cursor style"],
    ["Terminal", "cursorBlink", "Cursor blink"],
    ["Terminal", "lineEnding", "Line ending"],
  ])("%s: the %s note follows its own field's hint", (page, key, label) => {
    setConnectionsViewForTest({ folders: [], connections: [CUSTOM] });
    const Page = page === "Appearance" ? AppearanceSettings : TerminalSettings;
    act(() => root.render(<Page settings={BASE} onChange={vi.fn()} />));
    const note = q(`connection-override-${key}`) as HTMLElement;
    const field = note.closest(".settings-form__field") as HTMLElement;
    expect(field, key).not.toBeNull();
    expect(field.querySelector(".settings-form__label")?.textContent).toBe(label);
    const hint = field.querySelector(".settings-form__hint") as HTMLElement;
    expect(hint).not.toBeNull();
    expect(hint.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
