/**
 * #7896: Settings ▸ Default shell offers "Other shell…", which takes a path,
 * checks it the way a local-shell connection's Shell executable path is
 * checked, and warns when it cannot start.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AppSettings } from "@/types/connection";
import { GeneralSettings, type SettingsUpdate } from "./GeneralSettings";
import { TooltipProvider } from "@/components/ui";
import { checkCustomShellPath } from "@/services/api";
import { open } from "@/services/nativeDialog";

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue(["zsh", "bash"]),
  getWslDistroName: vi.fn(() => null),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));

vi.mock("@/services/api", () => ({
  getLogFilePath: vi.fn().mockResolvedValue("/tmp/termihub.log"),
  setFileLogLevel: vi.fn().mockResolvedValue(undefined),
  listCrashReports: vi.fn().mockResolvedValue([]),
  checkCustomShellPath: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/services/nativeDialog", () => ({ open: vi.fn() }));

const BASE: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

let container: HTMLDivElement;
let root: Root;

async function render(settings: AppSettings) {
  const onChange = vi.fn<(u: SettingsUpdate) => void>();
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <GeneralSettings settings={settings} onChange={onChange} />
      </TooltipProvider>
    );
  });
  return onChange;
}

/** Apply every recorded update in turn to `prev`. */
function appliedAll(onChange: ReturnType<typeof vi.fn>, prev: AppSettings): AppSettings {
  return onChange.mock.calls.reduce((doc: AppSettings, [u]) => {
    const update = u as SettingsUpdate;
    return typeof update === "function" ? update(doc) : update;
  }, prev);
}

/** Let the debounced path check run and its result land. */
async function settleCheck() {
  await act(async () => {
    vi.advanceTimersByTime(400);
    await Promise.resolve();
    await Promise.resolve();
  });
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("GeneralSettings — Other shell… (#7896)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(checkCustomShellPath).mockReset().mockResolvedValue(null);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ ...useAppStore.getInitialState(), defaultShell: "zsh" });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("offers Other shell… as the last option and selecting it stores custom", async () => {
    const onChange = await render(BASE);
    const trigger = q("settings-default-shell")!;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    const last = options[options.length - 1];
    expect(last.textContent).toBe("Other shell…");
    await act(async () => {
      last.focus();
      last.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    expect(appliedAll(onChange, BASE).defaultShell).toBe("custom");
  });

  it("shows no path field for a detected shell", async () => {
    await render({ ...BASE, defaultShell: "bash" });
    expect(q("settings-default-shell-path")).toBeNull();
  });

  it("persists a typed path", async () => {
    const prev = { ...BASE, defaultShell: "custom" };
    const onChange = await render(prev);
    const input = q("settings-default-shell-path") as HTMLInputElement;
    expect(input).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "/opt/local/bin/tcsh");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(appliedAll(onChange, prev).defaultCustomShellPath).toBe("/opt/local/bin/tcsh");
  });

  it("persists a path chosen with Choose file…", async () => {
    vi.mocked(open).mockResolvedValue("/opt/local/bin/ksh");
    const prev = { ...BASE, defaultShell: "custom" };
    const onChange = await render(prev);
    await act(async () => {
      q("settings-default-shell-path-browse")!.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(appliedAll(onChange, prev).defaultCustomShellPath).toBe("/opt/local/bin/ksh");
  });

  it("checks the path and warns when it was not found", async () => {
    vi.mocked(checkCustomShellPath).mockResolvedValue("notFound");
    await render({ ...BASE, defaultShell: "custom", defaultCustomShellPath: "/opt/missing/tcsh" });
    await settleCheck();
    expect(checkCustomShellPath).toHaveBeenCalledWith("/opt/missing/tcsh");
    const hint = q("settings-default-shell-path-hint")!;
    expect(hint.textContent).toBe(
      "The shell program /opt/missing/tcsh was not found. New terminal cannot open it."
    );
    expect(hint.className).toContain("warning");
    expect(hint.querySelector(".ui-field__hint-icon")).not.toBeNull();
    // A saved path that cannot start is flagged, not rejected (#8240): one
    // tone, amber, with no red invalid border and no aria-invalid.
    const input = q("settings-default-shell-path")!;
    expect(input.hasAttribute("aria-invalid")).toBe(false);
    expect(input.className).not.toContain("error");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(hint.id);
    expect(container.querySelector(".ui-field__msg")).toBeNull();
  });

  it("warns about a file that is not executable", async () => {
    vi.mocked(checkCustomShellPath).mockResolvedValue("notExecutable");
    await render({ ...BASE, defaultShell: "custom", defaultCustomShellPath: "/tmp/notes.txt" });
    await settleCheck();
    expect(q("settings-default-shell-path-hint")!.textContent).toBe(
      "The shell program /tmp/notes.txt is not executable."
    );
  });

  it("shows no warning for a path that starts", async () => {
    await render({ ...BASE, defaultShell: "custom", defaultCustomShellPath: "/bin/ksh" });
    await settleCheck();
    const hint = q("settings-default-shell-path-hint")!;
    expect(hint.className).not.toContain("warning");
    expect(container.textContent).not.toContain("(not found)");
  });

  it("asks for a path while none is set, naming what New terminal opens meanwhile", async () => {
    await render({ ...BASE, defaultShell: "custom" });
    await settleCheck();
    expect(checkCustomShellPath).not.toHaveBeenCalled();
    expect(q("settings-default-shell-path-hint")!.textContent).toContain(
      "Until then New terminal opens"
    );
  });

  it("reset clears the path too", async () => {
    const prev = { ...BASE, defaultShell: "custom", defaultCustomShellPath: "/opt/tcsh" };
    const onChange = await render(prev);
    act(() => q("settings-default-shell-reset")!.click());
    const next = appliedAll(onChange, prev);
    expect(next.defaultShell).toBeUndefined();
    expect(next.defaultCustomShellPath).toBeUndefined();
  });
});
