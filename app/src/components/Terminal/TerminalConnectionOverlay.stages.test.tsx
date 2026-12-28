import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { useAppStore } from "@/store/appStore";
import { recordConnectProgress, useConnectProgressStore } from "@/store/connectProgressBridge";
import { ABORTED_CONNECT_MESSAGE } from "@/store/reconnectHelpers";
import { connectTimeoutMessage } from "@/utils/connectTimeout";
import {
  connecting,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";

/** How often "Connection aborted" is on screen, and in the live announcement. */
function timesShown(root: Element | null | undefined): number {
  const copy = root?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll("[data-testid=content-overlay-live]").forEach((n) => n.remove());
  return copy?.textContent?.match(/Connection aborted/g)?.length ?? 0;
}
function timesAnnounced(root: Element | null | undefined): number {
  const live = root?.querySelector("[data-testid=content-overlay-live]");
  return live?.textContent?.match(/Connection aborted/g)?.length ?? 0;
}

const TAB_ID = "tab-stages";
const PANEL_ID = "panel-stages";

const harness = installSessionLifecycleHarness();

/** #5068: the backend's connect-stage reports drive the overlay's stepper. */
describe("TerminalConnectionOverlay — connect stages", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useConnectProgressStore.setState({ byTab: {} });
    useAppStore.setState({
      terminalSpawnErrors: {},
      terminalSpawnErrorKinds: {},
      terminalAutoRetryCount: {},
      terminalWaitingForAgent: {},
      terminalReattaching: {},
      terminalConnectDeadline: {},
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(props: Partial<Parameters<typeof TerminalConnectionOverlay>[0]> = {}) {
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="prod-db"
          isVisible={true}
          sessionType="ssh"
          target="db.internal"
          details={["port 22"]}
          {...props}
        />
      );
    });
  }

  const states = () =>
    Array.from(container.querySelectorAll<HTMLElement>(".ui-connect-progress__step")).map(
      (s) => `${s.textContent}:${s.dataset.state}`
    );

  it("advances the SSH stepper and shows the status line as stages arrive", async () => {
    harness.transport.setSession(TAB_ID, connecting());
    render();
    await flushSessionRegion();
    expect(states()).toEqual([
      "Resolve:active",
      "Connect:pending",
      "Host key:pending",
      "Authenticate:pending",
      "Shell:pending",
    ]);

    act(() =>
      recordConnectProgress({
        connectId: `${TAB_ID}:0`,
        stage: "authenticate",
        status: "Trying public key ~/.ssh/id_ed25519 for admin@db.internal",
      })
    );
    expect(states()).toEqual([
      "Resolve:done",
      "Connect:done",
      "Host key:done",
      "Authenticate:active",
      "Shell:pending",
    ]);
    expect(container.querySelector(".ui-connect-progress__status")?.textContent).toBe(
      "Trying public key ~/.ssh/id_ed25519 for admin@db.internal"
    );
    expect(container.textContent).toContain("db.internal");
    expect(container.textContent).toContain("port 22");
  });

  /** The headline and what the live region announces (#9389). */
  const headline = () => container.querySelector(".ui-content-overlay__heading")?.textContent;
  const announced = () =>
    container.querySelector("[data-testid=content-overlay-live]")?.textContent;

  it.each([
    ["resolve", "Connecting to db.internal…"],
    ["connect", "Connecting to db.internal…"],
    ["hostKey", "Signing in to db.internal…"],
    ["authenticate", "Signing in to db.internal…"],
    ["shell", "Starting shell on db.internal…"],
  ] as const)("heads an SSH connect on %s with %s (#9389)", async (stage, heading) => {
    harness.transport.setSession(TAB_ID, connecting());
    render();
    await flushSessionRegion();
    act(() => recordConnectProgress({ connectId: `${TAB_ID}:0`, stage, status: null }));
    await flushSessionRegion();
    expect(headline()).toBe(heading);
    expect(announced()).toBe(heading);
  });

  it("heads an SSH connect through a jump host by its stage (#9389)", async () => {
    harness.transport.setSession(TAB_ID, connecting());
    render({ details: ["port 22", "via bastion"] });
    await flushSessionRegion();
    act(() =>
      recordConnectProgress({ connectId: `${TAB_ID}:0`, stage: "authenticate", status: null })
    );
    await flushSessionRegion();
    expect(headline()).toBe("Signing in to db.internal…");
    expect(announced()).toBe("Signing in to db.internal…");
  });

  it("heads a telnet connect with Connecting on every stage (#9389)", async () => {
    harness.transport.setSession(TAB_ID, connecting());
    render({ sessionType: "telnet", details: [] });
    await flushSessionRegion();
    expect(headline()).toBe("Connecting to db.internal…");
    act(() => recordConnectProgress({ connectId: `${TAB_ID}:0`, stage: "session", status: null }));
    await flushSessionRegion();
    expect(headline()).toBe("Connecting to db.internal…");
  });

  it("heads an agent-hosted connect with Connecting (#9389)", async () => {
    harness.transport.setSession(TAB_ID, connecting());
    render({ viaAgent: true });
    await flushSessionRegion();
    expect(headline()).toBe("Connecting to db.internal…");
    expect(announced()).toBe("Connecting to db.internal…");
  });

  it("marks the reported stage failed when the connect fails", () => {
    recordConnectProgress({ connectId: `${TAB_ID}:0`, stage: "hostKey", status: null });
    useAppStore.setState({ terminalSpawnErrors: { [TAB_ID]: "SSH handshake failed" } });
    render();
    expect(container.querySelector(".ui-content-overlay__heading")?.textContent).toBe(
      "Connection failed"
    );
    expect(states()[2]).toBe("Host key:failed");
    expect(container.querySelector("[data-testid=terminal-connection-retry-btn]")).not.toBeNull();
    expect(
      container.querySelector("[data-testid=terminal-connection-cancel-btn]")?.textContent
    ).toBe("Close tab");
  });

  it("omits the stepper on failure when no stage was reported", () => {
    useAppStore.setState({ terminalSpawnErrors: { [TAB_ID]: "boom" } });
    render();
    expect(container.querySelector(".ui-connect-progress__steps")).toBeNull();
  });

  it("shows no one-step stepper when a local, WSL, Docker or plugin connect fails (#9663)", () => {
    for (const sessionType of ["local", "wsl", "docker", "my-plugin"]) {
      useAppStore.setState({ terminalSpawnErrors: { [TAB_ID]: "Couldn't start the shell" } });
      render({ sessionType, target: undefined, details: [] });
      expect(container.querySelector(".ui-connect-progress")?.getAttribute("data-phase")).toBe(
        "failed"
      );
      expect(container.querySelector(".ui-connect-progress__steps")).toBeNull();
      expect(states()).toEqual([]);
    }
  });

  it("still marks the failed step of an agent-hosted connect (#9663)", () => {
    useAppStore.setState({ terminalSpawnErrors: { [TAB_ID]: "boom" } });
    render({ sessionType: "local", viaAgent: true });
    expect(states()).toEqual(["Agent:done", "Start session:failed"]);
  });

  it("shows the timed-out and aborted resting phases", () => {
    useAppStore.setState({
      terminalSpawnErrors: { [TAB_ID]: connectTimeoutMessage("connecting") },
      terminalSpawnErrorKinds: { [TAB_ID]: "timeout" },
    });
    render({ sessionType: "telnet" });
    expect(container.querySelector(".ui-connect-progress")?.getAttribute("data-phase")).toBe(
      "timeout"
    );
    expect(container.textContent).toContain("Gave up after 1m 30s");

    useAppStore.setState({
      terminalSpawnErrors: { [TAB_ID]: ABORTED_CONNECT_MESSAGE },
      terminalSpawnErrorKinds: {},
    });
    render({ sessionType: "telnet" });
    expect(container.querySelector(".ui-connect-progress")?.getAttribute("data-phase")).toBe(
      "aborted"
    );
    expect(container.querySelector(".ui-content-overlay__heading")?.textContent).toBe(
      "Connection aborted"
    );
    // An abort is the user's choice, not an error: said once, with no red
    // error box repeating it, and its next steps are Retry and Close tab (#8041).
    expect(container.querySelector(".ui-connect-progress__error")).toBeNull();
    // Once on screen and once in the announcement, never repeated.
    expect(timesShown(container)).toBe(1);
    expect(timesAnnounced(container)).toBe(1);
    expect(container.querySelector("[data-testid=terminal-connection-retry-btn]")).not.toBeNull();
    expect(container.querySelector("[data-testid=terminal-connection-cancel-btn]")).not.toBeNull();
  });

  it("still shows a real connect failure's error in the error box (#8041)", () => {
    useAppStore.setState({
      terminalSpawnErrors: { [TAB_ID]: "boom: the server hung up" },
      terminalSpawnErrorKinds: {},
    });
    render({ sessionType: "telnet" });
    expect(container.querySelector(".ui-connect-progress")?.getAttribute("data-phase")).toBe(
      "failed"
    );
    expect(container.querySelector(".ui-connect-progress__error")?.textContent).toContain(
      "boom: the server hung up"
    );
  });

  it("shows Agent → Start session for an agent-hosted session", () => {
    useAppStore.setState({ terminalWaitingForAgent: { [TAB_ID]: "agent-1" } });
    render({ viaAgent: true });
    expect(states()).toEqual(["Agent:active", "Start session:pending"]);
    expect(container.textContent).toContain("via agent");
  });

  it("gives a local shell a single short stage", async () => {
    harness.transport.setSession(TAB_ID, connecting());
    render({ sessionType: "local", target: undefined, details: [] });
    await flushSessionRegion();
    expect(states()).toEqual(["Start session:active"]);
    expect(container.textContent).toContain("Local shell");
  });
});
