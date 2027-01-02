/**
 * #10211: the ten rows that used to hand-wire `SettingDefaultMarker` reset
 * like every other row: through `SettingsField`'s `defaultState`, so the reset
 * offers the standard Undo toast (which speaks the message, #9025), moves focus
 * to the row's control and Undo puts the value back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, useCallback, useRef, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AppSettings } from "@/types/connection";
import { showUndoToast } from "@/utils/undoableDelete";
import { applySettingsPatch } from "@/store/settingsPatch";
import type { SettingsUpdate } from "./GeneralSettings";
import {
  SettingsResetContext,
  settingResetMessage,
  type SettingsResetApi,
} from "./settingsResetUndo";
import { SafetyPromptSettings } from "./SafetyPromptSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { AccessibilitySettings } from "./AccessibilitySettings";
import { TerminalSettings } from "./TerminalSettings";

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
  fireAndForget: vi.fn(),
}));
vi.mock("@/utils/undoableDelete", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/undoableDelete")>()),
  showUndoToast: vi.fn(() => "undo-toast"),
}));
vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  getPlatform: vi.fn(() => "macos"),
}));
vi.mock("@/themes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  previewTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));

const mockedUndoToast = vi.mocked(showUndoToast);

const BASE: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

type Page = (props: {
  settings: AppSettings;
  onChange: (update: SettingsUpdate) => void;
}) => ReactElement | null;

interface Row {
  page: Page;
  label: string;
  testId: string;
  key: keyof AppSettings;
  changed: AppSettings[keyof AppSettings];
}

const ROWS: Row[] = [
  {
    page: SafetyPromptSettings,
    label: "Ask before closing a live session",
    testId: "settings-close-live-session-confirm",
    key: "closeLiveSessionConfirm",
    changed: "always",
  },
  {
    page: SafetyPromptSettings,
    label: "When a shell exits normally",
    testId: "settings-shell-exit-tab-action",
    key: "shellExitTabAction",
    changed: "keep",
  },
  {
    page: AppearanceSettings,
    label: "Font family",
    testId: "settings-font-family",
    key: "fontFamily",
    changed: "Menlo, monospace",
  },
  {
    page: AppearanceSettings,
    label: "Font size",
    testId: "settings-font-size",
    key: "fontSize",
    changed: 20,
  },
  {
    page: AppearanceSettings,
    label: "Line height",
    testId: "settings-line-height",
    key: "lineHeight",
    changed: 1.5,
  },
  {
    page: AccessibilitySettings,
    label: "Reduce motion",
    testId: "settings-reduce-motion",
    key: "reduceMotion",
    changed: "on",
  },
  {
    page: AccessibilitySettings,
    label: "Interface size",
    testId: "settings-interface-zoom",
    key: "interfaceZoom",
    changed: 1.5,
  },
  {
    page: TerminalSettings,
    label: "Scrollback buffer",
    testId: "settings-scrollback-buffer",
    key: "scrollbackBuffer",
    changed: 5000,
  },
  {
    page: TerminalSettings,
    label: "Delete transcripts after",
    testId: "settings-session-log-retention-days",
    key: "sessionLogRetentionDays",
    changed: 7,
  },
  {
    page: TerminalSettings,
    label: "Folder size limit",
    testId: "settings-session-log-max-size-mb",
    key: "sessionLogMaxSizeMb",
    changed: 256,
  },
];

let container: HTMLDivElement;
let root: Root;
/** The settings document as the harness holds it. */
let current: AppSettings;

/** A Settings panel stand-in: holds the document and lends the reset API. */
function Harness({ page: PageComponent, initial }: { page: Page; initial: AppSettings }) {
  const [doc, setDoc] = useState(initial);
  const docRef = useRef(doc);
  docRef.current = doc;
  current = doc;
  const onChange = useCallback((update: SettingsUpdate) => {
    setDoc((prev) => (typeof update === "function" ? update(prev) : update));
  }, []);
  const api = useRef<SettingsResetApi>({
    snapshot: () => docRef.current,
    restore: (patch) => setDoc((prev) => applySettingsPatch(prev, patch)),
  });
  return (
    <SettingsResetContext.Provider value={api.current}>
      <PageComponent settings={doc} onChange={onChange} />
    </SettingsResetContext.Provider>
  );
}

function q(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

describe("the ten hand-wired rows reset through defaultState (#10211)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each(ROWS)(
    "$label: reset offers Undo, moves focus to the control, and Undo restores",
    async ({ page, label, testId, key, changed }) => {
      const initial = { ...BASE, [key]: changed } as AppSettings;
      await act(async () => {
        root.render(<Harness page={page} initial={initial} />);
      });

      const reset = q(`${testId}-reset`);
      expect(reset).not.toBeNull();
      await act(async () => {
        reset!.focus();
        reset!.click();
      });

      expect(current[key]).toBeUndefined();
      expect(q(`${testId}-default`)).not.toBeNull();

      // The standard Undo toast, whose live region speaks the message.
      expect(mockedUndoToast).toHaveBeenCalledTimes(1);
      expect(mockedUndoToast.mock.calls[0][0]).toBe(settingResetMessage(label));

      // Focus went to the row's control, not the page.
      const active = document.activeElement as HTMLElement | null;
      expect(active).not.toBe(document.body);
      const field = q(`${testId}-default`)!.closest("[data-settings-field]");
      expect(field?.contains(active)).toBe(true);
      expect(active?.closest(".settings-form__label-row")).toBeNull();

      // Leaving the focused control must not write the old value back.
      await act(async () => {
        active?.blur();
      });
      expect(current[key]).toBeUndefined();

      await act(async () => {
        mockedUndoToast.mock.calls[0][1].onUndo();
      });
      expect(current[key]).toEqual(changed);
    }
  );
});

/** Set a controlled input's value the way a real keystroke would. */
function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function pressEnter(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("rapid back-to-back edits keep both fields (#10211, pattern of #2680)", () => {
  // `settings` stays FIXED (never fed back), which is the window before a
  // re-render; the resolver accumulates like SettingsPanel.handleSettingsChange.
  let doc: AppSettings;
  const onChange = (update: SettingsUpdate) => {
    doc = typeof update === "function" ? update(doc) : update;
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    doc = BASE;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("Terminal: two switches flipped before a re-render", async () => {
    await act(async () => {
      root.render(<TerminalSettings settings={BASE} onChange={onChange} />);
    });
    act(() => q("settings-copy-on-select")!.click());
    act(() => q("settings-middle-click-paste")!.click());
    expect(doc.copyOnSelect).toBe(true);
    expect(doc.middleClickPaste).toBeDefined();
    expect(doc.middleClickPaste).not.toBe(BASE.middleClickPaste);
  });

  it("Appearance: font size and line height committed before a re-render", async () => {
    await act(async () => {
      root.render(<AppearanceSettings settings={BASE} onChange={onChange} />);
    });
    const size = q("settings-font-size-input") as HTMLInputElement;
    act(() => size.focus());
    type(size, "20");
    pressEnter(size);
    const height = q("settings-line-height-input") as HTMLInputElement;
    act(() => height.focus());
    type(height, "1.5");
    pressEnter(height);
    expect(doc.fontSize).toBe(20);
    expect(doc.lineHeight).toBe(1.5);
  });
});
