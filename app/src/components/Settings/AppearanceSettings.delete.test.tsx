/**
 * Custom-theme delete: confirm first (with the "don't ask again" opt-out), then
 * a 10 s Undo toast that restores the theme (#5158) — through the shared
 * delete flow and its wording, like every list of saved items (#7940).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { resolveAgainst } from "@/test/settingsUpdate";
import { createRoot, Root } from "react-dom/client";
import { AppSettings } from "@/types/connection";
import type { ThemeDefinition } from "@/themes/types";
import type { ToastOptions } from "@/components/ui";
import { __emitSettingsViewForTest, stopSettingsSubscription } from "@/store/settingsBridge";
import { UNDO_WINDOW_MS } from "@/utils/undoableDelete";
import { AppearanceSettings } from "./AppearanceSettings";

const toastInfo = vi.fn((_message: string, _opts?: ToastOptions) => "toast-id");
const mockRestoreTheme = vi.fn();

vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn(), open: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({ writeTextFile: vi.fn(), readTextFile: vi.fn() }));
vi.mock("@/themes", async (orig) => ({
  ...(await orig<typeof import("@/themes")>()),
  applyTheme: vi.fn(),
  previewTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));
vi.mock("@/components/ui", async (orig) => ({
  ...(await orig<typeof import("@/components/ui")>()),
  toast: {
    info: (message: string, opts?: ToastOptions) => toastInfo(message, opts),
    error: vi.fn(),
    loading: vi.fn(),
  },
}));
vi.mock("./restoreTheme", () => ({
  restoreTheme: (...args: unknown[]) => mockRestoreTheme(...args),
}));

function customTheme(id: string, name: string): ThemeDefinition {
  return {
    id,
    name,
    colorScheme: "dark",
    baseTheme: "dark",
    colors: {} as ThemeDefinition["colors"],
  };
}

const ocean = customTheme("t1", "Ocean");
const settings: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
  theme: "custom:t1",
  customThemes: [customTheme("t0", "Forest"), ocean],
};

let container: HTMLDivElement;
let root: Root;

function render(onChange = vi.fn()) {
  act(() =>
    root.render(
      <AppearanceSettings settings={settings} onChange={resolveAgainst(settings, onChange)} />
    )
  );
  return onChange;
}

function click(testId: string) {
  const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  expect(el).not.toBeNull();
  act(() => el!.click());
}

const dialog = () => document.querySelector('[data-testid="confirm-delete-dialog"]');

describe("AppearanceSettings — custom theme delete (#5158)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    stopSettingsSubscription();
  });

  it("asks for confirmation before deleting, with the shared wording", () => {
    const onChange = render();
    click("appearance-theme-delete");
    expect(dialog()?.textContent).toContain("Delete theme “Ocean”?");
    expect(dialog()?.textContent).toContain("You can undo it right after.");
    expect(document.querySelector('[data-testid="confirm-delete-dont-ask-again"]')).not.toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the theme when the confirm is cancelled", () => {
    const onChange = render();
    click("appearance-theme-delete");
    click("confirm-delete-cancel");
    expect(dialog()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("deletes on confirm and offers a 10 s Undo that restores the theme", () => {
    const onChange = render();
    click("appearance-theme-delete");
    click("confirm-delete-confirm");

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ theme: "dark", customThemes: [settings.customThemes![0]] })
    );
    expect(onChange.mock.calls[0][0]).not.toHaveProperty("confirmUndoableDelete");
    const [message, opts] = toastInfo.mock.calls[0];
    expect(message).toBe("Deleted theme “Ocean”");
    expect(opts?.testId).toBe("theme-delete-undo-toast");
    expect(opts?.duration).toBe(UNDO_WINDOW_MS);
    expect(opts?.action?.label).toBe("Undo");

    opts!.action!.onClick();
    expect(mockRestoreTheme).toHaveBeenCalledWith(ocean, 1, "custom:t1", "dark");
    // A second press does nothing.
    opts!.action!.onClick();
    expect(mockRestoreTheme).toHaveBeenCalledTimes(1);
  });

  it("switches away from the active theme and Undo selects it again", () => {
    const onChange = render();
    click("appearance-theme-delete");
    click("confirm-delete-confirm");
    expect(onChange.mock.calls[0][0].theme).toBe("dark");
    toastInfo.mock.calls[0][1]!.action!.onClick();
    // Restores at its old position, re-selecting it when Dark is still chosen.
    expect(mockRestoreTheme).toHaveBeenCalledWith(ocean, 1, "custom:t1", "dark");
  });

  it("saves the opt-out together with the delete when the box is ticked", () => {
    const onChange = render();
    click("appearance-theme-delete");
    click("confirm-delete-dont-ask-again");
    click("confirm-delete-confirm");
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        customThemes: [settings.customThemes![0]],
        confirmUndoableDelete: false,
      })
    );
  });

  it("deletes without asking once opted out, still offering Undo", () => {
    act(() => __emitSettingsViewForTest({ ...settings, confirmUndoableDelete: false }, 1));
    const onChange = render();
    click("appearance-theme-delete");
    expect(dialog()).toBeNull();
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ theme: "dark" }));
    expect(toastInfo.mock.calls[0][1]?.action?.label).toBe("Undo");
  });
});
