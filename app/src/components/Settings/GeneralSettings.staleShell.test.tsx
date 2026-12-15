/**
 * #6991: a Default shell setting that names a shell no longer installed
 * shows as "<shell> (not found)" with a warning, never as a blank select.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AppSettings } from "@/types/connection";
import { GeneralSettings } from "./GeneralSettings";
import { TooltipProvider } from "@/components/ui";
import type { ShellType } from "@/types/terminal";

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

async function render(defaultShell?: ShellType) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <GeneralSettings settings={{ ...BASE, defaultShell }} onChange={() => {}} />
      </TooltipProvider>
    );
  });
}

const trigger = () =>
  container.querySelector<HTMLElement>("[data-testid='settings-default-shell']");

describe("GeneralSettings — stale default shell (#6991)", () => {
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

  it("shows an uninstalled default shell as '(not found)' and says so", async () => {
    await render("fish");
    expect(trigger()!.textContent).toContain("Fish (not found)");
    expect(container.textContent).toContain('"Fish" is not available on this computer any more');
  });

  it("changes nothing for an installed default shell", async () => {
    await render("bash");
    expect(trigger()!.textContent).not.toContain("(not found)");
    expect(container.textContent).toContain("Default shell for new local terminal sessions.");
  });

  it("changes nothing for the platform default", async () => {
    await render(undefined);
    expect(container.textContent).not.toContain("(not found)");
  });
});
