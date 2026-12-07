/**
 * A tunnel's or file server's tab shows its service's state (#6777): the
 * terminal tabs' mark, live from the store, and the state in its name.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Tab } from "./Tab";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import type { TerminalTab } from "@/types/terminal";
import type { TunnelState, TunnelStatus } from "@/types/tunnel";
import type { ServerState } from "@/types/embeddedServer";

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

function serviceTab(kind: "tunnel" | "server", id: string | null): TerminalTab {
  return {
    id: "svc-tab",
    sessionId: null,
    title: "Shop database",
    connectionType: "local",
    contentType: kind === "tunnel" ? "tunnel-editor" : "server-editor",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: true,
    ...(kind === "tunnel" ? { tunnelEditorMeta: { tunnelId: id } } : {}),
    ...(kind === "server" ? { serverEditorMeta: { serverId: id } } : {}),
  };
}

function setTunnel(status: TunnelStatus) {
  act(() =>
    useAppStore.setState({
      tunnelStates: { t1: { tunnelId: "t1", status } as TunnelState },
    })
  );
}

describe("Tab service state (#6777)", () => {
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    act(() => useAppStore.setState(useAppStore.getInitialState()));
  });

  function render(tab: TerminalTab, isDirty = false) {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    act(() => {
      root!.render(
        <TooltipProvider delayDuration={0}>
          <Tab tab={tab} isDirty={isDirty} onActivate={() => {}} onClose={() => {}} />
        </TooltipProvider>
      );
    });
  }
  const tabEl = () => document.querySelector('[role="tab"]')!;
  const dot = () => document.querySelector('[data-testid="tab-state-dot-svc-tab"]');

  it.each<[TunnelStatus, string, string]>([
    ["connected", "connected", "running"],
    ["reconnecting", "connecting", "reconnecting"],
    ["error", "failed", "error"],
  ])("a %s tunnel's tab shows the %s mark and says %s", (raw, mark, word) => {
    setTunnel(raw);
    render(serviceTab("tunnel", "t1"));
    expect(dot()?.className).toContain(`tab__state-dot--${mark}`);
    expect(dot()?.getAttribute("aria-label")?.toLowerCase()).toBe(word);
    expect(tabEl().getAttribute("aria-label")).toBe(`Shop database, tunnel, ${word}`);
    // The type icon stays: the mark is beside it, not in its place.
    expect(document.querySelector('[data-testid="tab-icon-svc-tab"]')).not.toBeNull();
  });

  it("a stopped tunnel's tab has no mark but still says its state", () => {
    setTunnel("disconnected");
    render(serviceTab("tunnel", "t1"));
    expect(dot()).toBeNull();
    expect(tabEl().getAttribute("aria-label")).toBe("Shop database, tunnel, stopped");
  });

  it("follows the service live, from running into error", () => {
    setTunnel("connected");
    render(serviceTab("tunnel", "t1"));
    expect(dot()?.className).toContain("tab__state-dot--connected");
    setTunnel("error");
    expect(dot()?.className).toContain("tab__state-dot--failed");
    expect(tabEl().getAttribute("aria-label")).toBe("Shop database, tunnel, error");
  });

  it("shows a file server's state", () => {
    act(() =>
      useAppStore.setState({
        embeddedServerStates: { s1: { serverId: "s1", status: "error" } as ServerState },
      })
    );
    render(serviceTab("server", "s1"));
    expect(dot()?.className).toContain("tab__state-dot--failed");
    expect(tabEl().getAttribute("aria-label")).toBe("Shop database, file server, error");
  });

  it("keeps the unsaved-changes dot apart from the state mark", () => {
    setTunnel("error");
    render(serviceTab("tunnel", "t1"), true);
    expect(dot()).not.toBeNull();
    expect(document.querySelector('[aria-label="Unsaved changes"]')).not.toBeNull();
    expect(tabEl().getAttribute("aria-label")).toBe(
      "Shop database, tunnel, error, unsaved changes"
    );
  });

  it("gives a new, unsaved service's tab no state", () => {
    setTunnel("error");
    render(serviceTab("tunnel", null));
    expect(dot()).toBeNull();
    expect(tabEl().hasAttribute("aria-label")).toBe(false);
  });
});
