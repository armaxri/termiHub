import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { TabContent } from "@/types/terminal";
import { ConnectOnShowGate } from "./ConnectOnShowGate";

function content(extra: Partial<TabContent>): TabContent {
  return {
    id: "rd",
    sessionId: null,
    title: "Build box",
    connectionType: "rdp",
    contentType: "remote-desktop",
    config: { type: "rdp", config: { host: "build" } },
    ...extra,
  };
}

// Standard mock required when importing useAppStore.
vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() => Promise.resolve({ version: "1", externalConnectionFiles: [] })),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

describe("ConnectOnShowGate (#7057)", () => {
  const release = vi.fn();
  let container: HTMLDivElement;
  let root: Root;
  const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);
  const render = (ui: React.ReactElement) => act(() => root.render(ui));
  const screen = { queryByTestId: q, getByTestId: q };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    release.mockReset().mockResolvedValue(undefined);
    useAppStore.setState({ releaseConnectOnShow: release });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("keeps a restored tab idle while it is hidden", () => {
    useAppStore.setState({ tabContent: { rd: content({ connectOnShow: true }) } });
    render(
      <ConnectOnShowGate tabId="rd" isVisible={false}>
        <div data-testid="body" />
      </ConnectOnShowGate>
    );
    expect(screen.queryByTestId("body")).toBeNull();
    expect(screen.getByTestId("connect-on-show-rd")).toBeTruthy();
    expect(release).not.toHaveBeenCalled();
  });

  it("releases the tab once it is shown", () => {
    useAppStore.setState({ tabContent: { rd: content({ connectOnShow: true }) } });
    render(
      <ConnectOnShowGate tabId="rd" isVisible>
        <div data-testid="body" />
      </ConnectOnShowGate>
    );
    expect(release).toHaveBeenCalledWith("rd");
  });

  it("mounts the body of a tab that is not waiting", () => {
    useAppStore.setState({ tabContent: { rd: content({}) } });
    render(
      <ConnectOnShowGate tabId="rd" isVisible={false}>
        <div data-testid="body" />
      </ConnectOnShowGate>
    );
    expect(screen.getByTestId("body")).toBeTruthy();
  });

  it("asks to confirm a held imported connection before connecting", () => {
    useAppStore.setState({
      tabContent: { rd: content({ connectOnShow: true, pendingImportedConnection: true }) },
    });
    render(
      <ConnectOnShowGate tabId="rd" isVisible>
        <div data-testid="body" />
      </ConnectOnShowGate>
    );
    expect(release).not.toHaveBeenCalled();
    expect(screen.queryByTestId("body")).toBeNull();
  });
});
