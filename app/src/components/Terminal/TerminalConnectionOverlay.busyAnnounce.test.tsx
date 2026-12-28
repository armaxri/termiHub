/**
 * Every busy variant of the terminal connection overlay (#4512) is announced
 * through the always-mounted polite live region — mounted empty, then filled —
 * and never through a live heading, so screen readers speak it exactly once.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot, Root } from "react-dom/client";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: () => Promise.resolve(),
}));

import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { useAppStore } from "@/store/appStore";
import {
  connected,
  connecting,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import type { ProjectedSessionLifecycle } from "@/store/sessionBridge";

const TAB_ID = "tab-busy";
const PANEL_ID = "panel-busy";

const harness = installSessionLifecycleHarness();

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({
    terminalSpawnErrors: {},
    terminalSpawnErrorKinds: {},
    terminalAutoRetryCount: {},
    terminalWaitingForAgent: {},
    terminalRetryCounters: {},
    terminalReattaching: {},
    terminalConnectDeadline: {},
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

type OverlayProps = Partial<ComponentProps<typeof TerminalConnectionOverlay>>;

function overlay(props: OverlayProps = {}) {
  return (
    <TerminalConnectionOverlay
      tabId={TAB_ID}
      panelId={PANEL_ID}
      tabTitle="build-host"
      isVisible={true}
      {...props}
    />
  );
}

function liveRegion(): HTMLElement | null {
  return container.querySelector("[data-testid='content-overlay-live']");
}

function heading(): HTMLElement | null {
  return container.querySelector(".ui-content-overlay__heading");
}

interface Variant {
  name: string;
  life: ProjectedSessionLifecycle;
  store: Partial<ReturnType<typeof useAppStore.getState>>;
  /** Overlay props beyond the defaults (a shell session, #8755). */
  props?: OverlayProps;
  heading: string;
  announcement: string;
}

const VARIANTS: Variant[] = [
  {
    name: "connecting",
    life: connecting(),
    store: {},
    // The headline is announced as shown (#9389).
    heading: "Connecting to build-host…",
    announcement: "Connecting to build-host…",
  },
  {
    name: "auto-retry connecting",
    life: connected(),
    store: { terminalAutoRetryCount: { [TAB_ID]: 2 } },
    // Worded by the one reconnecting helper, as every reconnect screen (#9782).
    heading: "Reconnecting to build-host…",
    // Retry 2 of the shared reconnect policy's budget (#5397).
    announcement: "Reconnecting to build-host… Attempt 2 of 10",
  },
  {
    name: "waiting for agent",
    life: connected(),
    store: { terminalWaitingForAgent: { [TAB_ID]: "agent-1" } },
    heading: "Connecting to build-host…",
    announcement:
      "Connecting to build-host… Waiting for the agent to connect before starting the session.",
  },
  {
    // A local shell starts rather than connects (#8755).
    name: "starting a shell",
    life: connecting(),
    store: {},
    props: { sessionType: "local", target: "Zsh" },
    heading: "Starting Zsh…",
    announcement: "Starting Zsh…",
  },
  {
    name: "auto-retry starting a WSL shell",
    life: connected(),
    store: { terminalAutoRetryCount: { [TAB_ID]: 2 } },
    props: { sessionType: "wsl", target: "Ubuntu-22.04" },
    heading: "Restarting Ubuntu-22.04…",
    announcement: "Restarting Ubuntu-22.04… Attempt 2 of 10",
  },
  {
    name: "restoring session",
    life: connected(),
    store: { terminalReattaching: { [TAB_ID]: true } },
    heading: "Restoring session…",
    announcement: "Restoring session… Loading cached scrollback from the background session.",
  },
];

describe.each(VARIANTS)("TerminalConnectionOverlay busy variant: $name (#4512)", (variant) => {
  async function render(): Promise<void> {
    harness.transport.setSession(TAB_ID, variant.life);
    useAppStore.setState(variant.store);
    act(() => root.render(overlay(variant.props)));
    await flushSessionRegion();
  }

  it("announces through a polite live region, never through the heading", async () => {
    await render();
    expect(heading()?.textContent).toBe(variant.heading);
    expect(heading()?.getAttribute("role")).toBeNull();
    expect(heading()?.getAttribute("aria-live")).toBeNull();
    expect(liveRegion()?.getAttribute("role")).toBe("status");
    expect(liveRegion()?.getAttribute("aria-live")).toBe("polite");
    expect(liveRegion()?.textContent).toBe(variant.announcement);
    const announcing = container.querySelectorAll("[role='status'], [role='alert'], [aria-live]");
    expect(announcing).toHaveLength(1);
  });

  it("mounts the region before its text", async () => {
    harness.transport.setSession(TAB_ID, variant.life);
    useAppStore.setState(variant.store);
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((recs) => records.push(...recs));
    observer.observe(container, { childList: true, subtree: true, characterData: true });
    act(() => root.render(overlay(variant.props)));
    await flushSessionRegion();
    records.push(...observer.takeRecords());
    observer.disconnect();
    const region = liveRegion();
    expect(region?.textContent).toBe(variant.announcement);
    const textAdds = records.filter(
      (r) => r.target === region && r.type === "childList" && r.addedNodes.length > 0
    );
    expect(textAdds.length).toBeGreaterThan(0);
  });

  it("does not re-announce on unchanged re-renders", async () => {
    await render();
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((recs) => mutations.push(...recs));
    observer.observe(liveRegion() as HTMLElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    for (let i = 0; i < 3; i++) act(() => root.render(overlay(variant.props)));
    await flushSessionRegion();
    observer.disconnect();
    expect(mutations).toHaveLength(0);
  });
});
