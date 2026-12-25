/**
 * #8845: Settings ▸ Default shell offers the WSL distributions from the one
 * list of local shells, a saved distribution that is gone shows
 * "(not found)", and an unreadable list neither hides nor flags a WSL default.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { useLocalShellSources } from "@/store/localShellChoices";
import { AppSettings } from "@/types/connection";
import type { WslDistributionListing } from "@/types/generated/WslDistributionListing";
import { GeneralSettings } from "./GeneralSettings";
import { TooltipProvider } from "@/components/ui";
import { listWslDistributions } from "@/services/api";

vi.mock("@/utils/shell-detection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/shell-detection")>()),
  detectAvailableShells: vi.fn().mockResolvedValue(["powershell", "cmd"]),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));

vi.mock("@/services/api", () => ({
  getLogFilePath: vi.fn().mockResolvedValue("C:/termihub.log"),
  setFileLogLevel: vi.fn().mockResolvedValue(undefined),
  listCrashReports: vi.fn().mockResolvedValue([]),
  listWslDistributions: vi.fn(),
}));

const BASE: AppSettings = {
  version: "1",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

let container: HTMLDivElement;
let root: Root;

async function render(wsl: WslDistributionListing, defaultShell?: string) {
  vi.mocked(listWslDistributions).mockResolvedValue(wsl);
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <GeneralSettings settings={{ ...BASE, defaultShell }} onChange={() => {}} />
      </TooltipProvider>
    );
  });
  // Let the shell detection settle.
  await act(async () => {
    await Promise.resolve();
  });
}

const trigger = () =>
  container.querySelector<HTMLElement>("[data-testid='settings-default-shell']");

/** Open the Default shell select and read its option values. */
function optionValues(): string[] {
  const select = trigger()!;
  act(() => {
    select.focus();
    select.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  return Array.from(
    document.querySelectorAll<HTMLElement>('[role="option"]'),
    (o) => o.getAttribute("data-value") ?? ""
  );
}

describe("GeneralSettings — WSL distributions as Default shell (#8845)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ ...useAppStore.getInitialState(), defaultShell: "powershell" });
    useLocalShellSources.setState({ shells: null, wsl: null });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers each installed distribution after the detected shells", async () => {
    await render({ state: "listed", distros: ["Ubuntu", "Debian"] });
    expect(optionValues()).toEqual([
      "__platform_default__",
      "powershell",
      "cmd",
      "wsl:Ubuntu",
      "wsl:Debian",
      "custom",
    ]);
  });

  it("shows a chosen distribution under its WSL name", async () => {
    await render({ state: "listed", distros: ["Ubuntu"] }, "wsl:Ubuntu");
    expect(trigger()!.textContent).toContain("WSL: Ubuntu");
    expect(trigger()!.textContent).not.toContain("(not found)");
  });

  it("shows a saved distribution that is gone as '(not found)'", async () => {
    await render({ state: "listed", distros: ["Debian"] }, "wsl:Ubuntu");
    expect(trigger()!.textContent).toContain("WSL: Ubuntu (not found)");
    expect(container.textContent).toContain("“WSL: Ubuntu” is not available");
  });

  it("keeps a WSL default, unflagged, while the list cannot be read", async () => {
    await render({ state: "unreadable", reason: "wsl.exe did not answer" }, "wsl:Ubuntu");
    expect(trigger()!.textContent).toContain("WSL: Ubuntu");
    expect(trigger()!.textContent).not.toContain("(not found)");
    expect(optionValues()).toContain("__wsl_unreadable__");
  });
});
