/**
 * #7893: Default shell, Log file verbosity and the General switches show
 * "Default" at their default and "Reset to default" once changed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AppSettings } from "@/types/connection";
import { GeneralSettings, type SettingsUpdate } from "./GeneralSettings";
import { TooltipProvider } from "@/components/ui";
import { setFileLogLevel } from "@/services/api";

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue(["zsh", "bash"]),
  getWslDistroName: vi.fn(() => null),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));

vi.mock("@/services/api", () => ({
  getLogFilePath: vi.fn().mockResolvedValue("/tmp/termihub.log"),
  setFileLogLevel: vi.fn().mockResolvedValue(undefined),
  listCrashReports: vi.fn().mockResolvedValue([]),
}));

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

/** Apply the n-th recorded update to `prev`. */
function applied(onChange: ReturnType<typeof vi.fn>, prev: AppSettings, n = 0): AppSettings {
  const u = onChange.mock.calls[n][0] as SettingsUpdate;
  return typeof u === "function" ? u(prev) : u;
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const CASES: [string, keyof AppSettings, unknown][] = [
  ["settings-default-shell", "defaultShell", "bash"],
  ["settings-experimental-features", "experimentalFeaturesEnabled", true],
  ["settings-file-log-level", "fileLogLevel", "debug"],
  ["settings-show-crash-report-notice", "showCrashReportNotice", false],
];

describe("GeneralSettings default markers (#7893)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ ...useAppStore.getInitialState(), defaultShell: "zsh" });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each(CASES)("%s shows Default when unset", async (id) => {
    await render(BASE);
    expect(q(`${id}-default`)?.textContent).toBe("Default");
    expect(q(`${id}-reset`)).toBeNull();
  });

  it.each(CASES)("%s offers Reset once changed, and reset unsets it", async (id, key, changed) => {
    const prev = { ...BASE, [key]: changed };
    const onChange = await render(prev);
    act(() => q(`${id}-reset`)!.click());
    expect(applied(onChange, prev)[key]).toBeUndefined();
  });

  it("applies the default log level live on reset", async () => {
    await render({ ...BASE, fileLogLevel: "trace" });
    act(() => q("settings-file-log-level-reset")!.click());
    expect(setFileLogLevel).toHaveBeenLastCalledWith("info");
  });
});
