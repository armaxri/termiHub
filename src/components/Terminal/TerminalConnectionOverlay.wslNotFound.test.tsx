/**
 * #6991: a saved WSL connection whose distribution was unregistered or
 * renamed fails with a typed not-found. The failure screen names it, says
 * how to fix it, keeps wsl.exe's own words behind Details, and **Edit
 * connection** lands on the Distribution field.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn(() => Promise.resolve()),
}));

import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { useAppStore } from "@/store/appStore";

const TAB_ID = "tab-wsl";
const PANEL_ID = "panel-wsl";
const RAW = 'The WSL distribution "Ubuntu-22.04" is not installed.';

let container: HTMLDivElement;
let root: Root;
const openConnectionEditorTab = vi.fn();

const query = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function renderFailure(props: { connectionId?: string; distribution?: string } = {}) {
  useAppStore.setState({
    terminalSpawnErrors: { [TAB_ID]: RAW },
    terminalSpawnErrorKinds: { [TAB_ID]: "not-found" },
  });
  act(() => {
    root.render(
      <TerminalConnectionOverlay
        tabId={TAB_ID}
        panelId={PANEL_ID}
        tabTitle="Ubuntu"
        isVisible={true}
        sessionType="wsl"
        {...props}
      />
    );
  });
}

describe("TerminalConnectionOverlay — missing WSL distribution (#6991)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useAppStore.setState({
      terminalSpawnErrors: {},
      terminalSpawnErrorKinds: {},
      terminalAutoRetryCount: {},
      terminalWaitingForAgent: {},
      terminalRetryCounters: {},
      terminalReattaching: {},
      openConnectionEditorTab,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names the missing distribution and how to fix it", () => {
    renderFailure({ connectionId: "conn-wsl", distribution: "Ubuntu-22.04" });
    expect(document.querySelector(".ui-content-overlay__heading")?.textContent).toBe(
      "WSL distribution not found"
    );
    expect(container.textContent).toContain("'Ubuntu-22.04' is not installed");
    expect(container.textContent).toContain("wsl --install -d Ubuntu-22.04");
    expect(query("terminal-connection-wsl-copy-btn")).not.toBeNull();
    // The raw text goes behind Details, not the prominent error box.
    expect(query("terminal-connection-error-details")?.textContent).toContain(RAW);
    expect(document.querySelector(".ui-connect-progress__error")).toBeNull();
  });

  it("Edit connection opens the editor on the Distribution field", () => {
    renderFailure({ connectionId: "conn-wsl", distribution: "Ubuntu-22.04" });
    act(() => query("terminal-connection-edit-btn")!.click());
    expect(openConnectionEditorTab).toHaveBeenCalledTimes(1);
    const [id, , focus] = openConnectionEditorTab.mock.calls[0] as [
      string,
      unknown,
      { field: string },
    ];
    expect(id).toBe("conn-wsl");
    expect(focus.field).toBe("distribution");
  });
});
