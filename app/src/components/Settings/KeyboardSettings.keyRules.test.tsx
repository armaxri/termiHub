/**
 * The shortcut recorder follows the shared key rules (#9142): a key without
 * Ctrl, Alt or Cmd is refused with the reason, and a key an automation's
 * hotkey holds is reported as taken, with Show and Reassign (with Undo).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { KeyboardSettings } from "./KeyboardSettings";
import { clearOverrides, formatActionBindings, getOverrides } from "@/services/keybindings";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { useAppStore } from "@/store/appStore";
import { automationWith } from "@/test/automationEditorHarness";
import { useAutomationEditor } from "@/components/AutomationEditor/automationEditorStore";
import type { Automation } from "@/types/generated/Automation";

const toastInfo = vi.hoisted(() => vi.fn());

vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: toastInfo } };
});

vi.mock("@/utils/cheatSheetPdf", () => ({
  exportCheatSheet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

let container: HTMLDivElement;
let root: Root;
const saveAutomation = vi.fn(async (a: Automation) => a);

const deploy = automationWith([], {
  id: "deploy",
  name: "Deploy",
  triggers: [{ kind: "hotkey", binding: "Ctrl+Alt+B" }],
});

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <KeyboardSettings />
      </TooltipProvider>
    );
  });
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const notice = () => byTestId("keyboard-settings-conflict");
const overrideOf = (action: string) => getOverrides().find((o) => o.action === action)?.key;

/** Dispatch a keydown on the focused element, the way a real key press arrives. */
function press(key: string, init: KeyboardEventInit = {}) {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  });
}

/** Record `key` for `action` and let the chord window elapse. */
async function record(action: string, key: string, init: KeyboardEventInit = {}) {
  await act(async () => byTestId(`keybinding-change-${action}`)!.click());
  press(key, init);
  await act(async () => {
    vi.advanceTimersByTime(2000);
    await Promise.resolve();
  });
}

setupSettingsRegion();

beforeEach(() => {
  vi.useFakeTimers();
  clearOverrides();
  toastInfo.mockClear();
  saveAutomation.mockClear();
  seedSettings({ keybindingOverrides: undefined, terminalKeyPassthrough: undefined });
  useAppStore.setState({ automations: [deploy], saveAutomationToBackend: saveAutomation });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearOverrides();
  useAppStore.setState({ automations: [] });
  useAutomationEditor.getState().close();
  vi.useRealTimers();
});

describe("a key without Ctrl, Alt or Cmd (#9142)", () => {
  it.each<[string, string, KeyboardEventInit, string]>([
    ["a plain letter", "n", { code: "KeyN" }, "N"],
    ["a digit", "5", { code: "Digit5" }, "5"],
    ["Space", " ", { code: "Space" }, "Space"],
    ["Enter", "Enter", { code: "Enter" }, "Enter"],
  ])("refuses %s on New terminal and says why", async (_, key, init, shown) => {
    const before = formatActionBindings("new-terminal");
    await render();
    await record("new-terminal", key, init);
    expect(notice()!.textContent).toContain(
      `${shown} on its own would fire while you type. Add Ctrl or Alt. ` +
        "New terminal shortcut unchanged."
    );
    expect(overrideOf("new-terminal")).toBeUndefined();
    expect(formatActionBindings("new-terminal")).toBe(before);
  });

  it("accepts Ctrl plus a letter", async () => {
    await render();
    await record("new-terminal", "y", { ctrlKey: true, altKey: true, code: "KeyY" });
    expect(notice()).toBeNull();
    expect(formatActionBindings("new-terminal")).toBe("Ctrl+Alt+Y");
  });
});

describe("a key an automation's hotkey holds (#9142)", () => {
  it("is reported as taken by the automation", async () => {
    await render();
    await record("new-terminal", "b", { ctrlKey: true, altKey: true, code: "KeyB" });
    expect(notice()!.textContent).toContain(
      "“Ctrl+Alt+B” is already used by the automation “Deploy”."
    );
    expect(overrideOf("new-terminal")).toBeUndefined();
    expect(byTestId("keybinding-conflict-show")?.textContent).toBe("Show “Deploy”");
  });

  it("Show opens the automation", async () => {
    await render();
    await record("new-terminal", "b", { ctrlKey: true, altKey: true, code: "KeyB" });
    await act(async () => byTestId("keybinding-conflict-show")!.click());
    expect(useAutomationEditor.getState().editing?.automation.id).toBe("deploy");
  });

  it("Reassign clears the automation's hotkey and takes the keys, with Undo", async () => {
    await render();
    await record("new-terminal", "b", { ctrlKey: true, altKey: true, code: "KeyB" });
    await act(async () => byTestId("keybinding-conflict-reassign")!.click());

    expect(saveAutomation).toHaveBeenCalledWith({ ...deploy, triggers: [] });
    expect(formatActionBindings("new-terminal")).toBe("Ctrl+Alt+B");
    // Spoken once, through the toast; the polite region stays silent (#9173, #9025).
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(byTestId("keyboard-settings-announcement")!.textContent).toBe("");
    const [message, opts] = toastInfo.mock.lastCall!;
    expect(message).toBe("Ctrl+Alt+B moved from Deploy to New terminal");

    await act(async () => opts.action.onClick());
    expect(overrideOf("new-terminal")).toBeUndefined();
    expect(saveAutomation).toHaveBeenLastCalledWith(deploy);
  });
});
