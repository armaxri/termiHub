/**
 * #5555 — "X11 forwarding by default" is opt-in, like OpenSSH's `ForwardX11 no`.
 *
 * A fresh profile (no stored value) shows the toggle off and explains what
 * turning it on exposes; a stored `true` from an existing profile stays on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AppSettings } from "@/types/connection";
import { ConnectionDefaultsSettings } from "./ConnectionDefaultsSettings";
import { TooltipProvider } from "@/components/ui";

vi.mock("@/utils/shell-detection", () => ({
  detectAvailableShells: vi.fn().mockResolvedValue([]),
  getWslDistroName: vi.fn(() => null),
}));

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
  frontendError: vi.fn(),
}));

vi.mock("@/services/api", () => ({
  getLogFilePath: vi.fn().mockResolvedValue("/tmp/termihub.log"),
  setFileLogLevel: vi.fn().mockResolvedValue(undefined),
}));

const FRESH: AppSettings = {
  version: "2",
  externalConnectionFiles: [],
  powerMonitoringEnabled: true,
  fileBrowserEnabled: true,
};

let container: HTMLDivElement;
let root: Root;

async function renderWith(settings: AppSettings) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionDefaultsSettings settings={settings} onChange={vi.fn()} />
      </TooltipProvider>
    );
  });
  return container.querySelector<HTMLElement>("[data-testid='settings-default-x11-forwarding']");
}

describe("ConnectionDefaultsSettings — X11 forwarding default (#5555)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is off in a fresh profile", async () => {
    const toggle = await renderWith(FRESH);
    expect(toggle).not.toBeNull();
    expect(toggle!.getAttribute("aria-checked")).toBe("false");
  });

  it("keeps an existing profile's explicit on", async () => {
    const toggle = await renderWith({ ...FRESH, defaultX11Forwarding: true });
    expect(toggle!.getAttribute("aria-checked")).toBe("true");
  });

  it("explains what turning it on exposes", async () => {
    await renderWith(FRESH);
    // The safety sentence stays visible; the details sit behind the "?" (#5900).
    const hint = container.querySelector("[data-testid='settings-default-x11-forwarding-hint']");
    expect(hint?.textContent).toContain("read what you type");
    const help = container.querySelector<HTMLElement>(
      "[data-testid='settings-default-x11-forwarding-help']"
    )!;
    act(() => help.click());
    expect(document.body.textContent).toContain("Off by default");
    expect(document.body.textContent).toContain("local X server");
  });
});

describe("ConnectionDefaultsSettings — default markers (#7893)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("marks X11 forwarding and File browser at their defaults", async () => {
    await renderWith(FRESH);
    expect(q("settings-default-x11-forwarding-default")).not.toBeNull();
    expect(q("toggle-file-browser-default")).not.toBeNull();
  });

  it("offers Reset once changed", async () => {
    await renderWith({ ...FRESH, defaultX11Forwarding: true, fileBrowserEnabled: false });
    expect(q("settings-default-x11-forwarding-reset")).not.toBeNull();
    expect(q("toggle-file-browser-reset")).not.toBeNull();
  });
});
