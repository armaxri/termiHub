/**
 * Every status-bar session chip says when its session is down (#9387): the
 * SSH, serial, telnet and local-shell / WSL chips append their tab mark's
 * word ("Reconnecting", "Waiting for <device>", "Connection failed",
 * "Session ended", "Process exited") and grey, as the remote-desktop chip
 * does, so a down session never shows its facts as if it were live, and never
 * by colour alone.
 */
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";

const api = vi.hoisted(() => ({ getSerialLineState: vi.fn() }));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  ...api,
}));
vi.mock("@/components/CredentialStoreIndicator", () => ({ CredentialStoreIndicator: () => null }));
vi.mock("./PortableBadge", () => ({ PortableBadge: () => null }));
vi.mock("./UpdateIndicator", () => ({ UpdateIndicator: () => null }));

import { useAppStore } from "@/store/appStore";
import { StatusBar } from "./StatusBar";
import type { ConnectionConfig, TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { flushAsync } from "@/test/flushAsync";
import { useSshHostKeyTrustStore } from "@/store/sshHostKeyTrustBridge";
import { useSerialLineStore } from "@/services/serialLine";
import {
  connected,
  disconnected,
  failed,
  flushSessionRegion,
  installSessionLifecycleHarness,
  reconnecting,
  withExit,
} from "@/test/sessionLifecycleRegionTestHarness";

const harness = installSessionLifecycleHarness();
const TAB = "tab-1";

const SSH: ConnectionConfig = {
  type: "ssh",
  config: { host: "build.example.com", port: 22, username: "ci", authMethod: "agent" },
};
const SERIAL: ConnectionConfig = {
  type: "serial",
  config: { port: "/dev/tty.usbserial-A10K3P2Q", baudRate: "115200" },
};
const TELNET: ConnectionConfig = { type: "telnet", config: { host: "switch.lab", port: 23 } };
const LOCAL: ConnectionConfig = { type: "local", config: { shell: "zsh" } };
const WSL: ConnectionConfig = { type: "wsl", config: { distribution: "Ubuntu" } };
const DOCKER: ConnectionConfig = {
  type: "docker",
  config: { containerMode: "existing", existingContainer: "shop-web-1" },
};
const PODMAN_COMPOSE: ConnectionConfig = {
  type: "docker",
  config: { runtime: "podman", containerMode: "compose", composeService: "shop/web" },
};

type Life = Parameters<typeof harness.transport.setSession>[1];

/** The device-wait reconnect of an unplugged serial adapter (#7111, #9390). */
const DEVICE_GONE: Life = {
  ...reconnecting({ phase: "waiting", attempt: 0, delayMs: 0 }),
  endCause: "device_gone",
  waitingForDevice: "/dev/tty.usbserial-A10K3P2Q",
} as Life;

/** A local shell whose process exited with code 1 (#5955). */
const EXITED: Life = withExit(disconnected("unexpected"), { reason: "clean", code: 1 });

function setActiveTab(config: ConnectionConfig) {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: TAB,
    sessionId: "s1",
    title: "target",
    connectionType: config.type,
    contentType: "terminal",
    config,
    panelId: leafId,
    isActive: true,
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

function chip(testId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  expect(el).not.toBeNull();
  return el as HTMLElement;
}

describe("StatusBar — session chips say a down session (#9387)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    api.getSerialLineState.mockResolvedValue({
      dtr: true,
      rts: true,
      rtsFlowControlled: false,
      baudRate: 115200,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useSshHostKeyTrustStore.setState({ byTab: {} });
    useSerialLineStore.setState({ states: {} });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderWith(config: ConnectionConfig, life: Life) {
    setActiveTab(config);
    harness.transport.setSession(TAB, life);
    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushSessionRegion();
    await flushAsync();
  }

  /** The chip appends the state, greys, and leads its tooltip with it. */
  function expectDown(el: HTMLElement, facts: string, word: string) {
    expect(el.textContent).toContain(`${facts} · ${word}`);
    expect(el.dataset.down).toBe("true");
    expect(el.classList).toContain("status-bar__item--down");
    expect(tooltipOf(el)).toMatch(new RegExp(`^${word}\\n`));
  }

  function expectLive(el: HTMLElement) {
    expect(el.dataset.down).toBeUndefined();
    expect(el.classList).not.toContain("status-bar__item--down");
  }

  describe("SSH", () => {
    it("says Reconnecting while a reconnect runs", async () => {
      await renderWith(SSH, reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 }));
      expectDown(chip("status-bar-ssh"), "SSH: ci@build.example.com:22", "Reconnecting");
      expect(chip("status-bar-ssh").getAttribute("aria-label")).toMatch(/^Reconnecting\. /);
    });

    it("says Connection failed once the retries gave up", async () => {
      await renderWith(SSH, failed("Connection refused"));
      expectDown(chip("status-bar-ssh"), "SSH: ci@build.example.com:22", "Connection failed");
    });

    it("shows only its facts while live", async () => {
      await renderWith(SSH, connected());
      expectLive(chip("status-bar-ssh"));
      expect(chip("status-bar-ssh").textContent).not.toContain(" · ");
    });
  });

  describe("serial", () => {
    it("says it waits for the unplugged device, and offers no rate menu", async () => {
      await renderWith(SERIAL, DEVICE_GONE);
      const el = chip("status-bar-serial");
      expectDown(el, "tty.usbserial-A10K3P2Q · 115200 8N1", "Waiting for tty.usbserial-A10K3P2Q");
      // No port to switch the rate of: a plain chip, not a menu button.
      expect(el.tagName).toBe("SPAN");
    });

    it("keeps its rate menu while live", async () => {
      await renderWith(SERIAL, connected());
      const el = chip("status-bar-serial");
      expectLive(el);
      expect(el.tagName).toBe("BUTTON");
      expect(el.textContent).toBe("tty.usbserial-A10K3P2Q · 115200 8N1");
    });
  });

  describe("telnet", () => {
    it("says Session ended once the link dropped", async () => {
      await renderWith(
        TELNET,
        withExit(disconnected("unexpected"), { code: null, reason: "dropped" })
      );
      expectDown(chip("status-bar-telnet"), "Telnet: switch.lab:23", "Session ended");
    });

    it("shows only its facts while live", async () => {
      await renderWith(TELNET, connected());
      expectLive(chip("status-bar-telnet"));
      expect(chip("status-bar-telnet").textContent).not.toContain("Session ended");
    });
  });

  describe("local shell and WSL", () => {
    it("says Process exited once the shell exited", async () => {
      await renderWith(LOCAL, EXITED);
      const el = chip("status-bar-local-shell");
      expect(el.textContent).toMatch(/ · Process exited$/);
      expect(el.dataset.down).toBe("true");
      expect(tooltipOf(el)).toMatch(/^Process exited\n/);
    });

    it("says the WSL session's state too", async () => {
      await renderWith(WSL, reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 }));
      expectDown(chip("status-bar-local-shell"), "WSL: Ubuntu", "Reconnecting");
    });

    it("shows only the shell while live", async () => {
      await renderWith(LOCAL, connected());
      const el = chip("status-bar-local-shell");
      expectLive(el);
      expect(el.textContent).not.toContain(" · ");
    });
  });

  describe("Docker and Podman (#10267)", () => {
    it("names the runtime and container while live", async () => {
      await renderWith(DOCKER, connected());
      const el = chip("status-bar-docker");
      expectLive(el);
      expect(el.textContent).toBe("Docker: shop-web-1");
      expect(tooltipOf(el)).toBe("Docker container: shop-web-1");
    });

    it("names a Podman Compose service", async () => {
      await renderWith(PODMAN_COMPOSE, connected());
      expect(chip("status-bar-docker").textContent).toBe("Podman: shop/web");
    });

    it("says Process exited once the container shell exited", async () => {
      await renderWith(DOCKER, EXITED);
      expectDown(chip("status-bar-docker"), "Docker: shop-web-1", "Process exited");
    });

    it("says Reconnecting while a reconnect runs", async () => {
      await renderWith(DOCKER, reconnecting({ phase: "connecting", attempt: 1, delayMs: 0 }));
      expectDown(chip("status-bar-docker"), "Docker: shop-web-1", "Reconnecting");
    });

    it("is the only session chip on a Docker tab", async () => {
      await renderWith(DOCKER, connected());
      expect(document.querySelector('[data-testid="status-bar-local-shell"]')).toBeNull();
    });
  });
});
