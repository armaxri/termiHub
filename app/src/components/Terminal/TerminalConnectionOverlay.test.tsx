import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { useAppStore } from "@/store/appStore";
import {
  connectionErrorKindFromCode,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import { parseBackendError } from "@/utils/backendErrorCode";
import {
  connecting,
  flushSessionRegion,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";

vi.mock("lucide-react", async (importOriginal) => ({
  // The real glyphs the shared maps (MEANING_ICONS) import, then the stubs.
  ...(await importOriginal<typeof import("lucide-react")>()),
  ChevronRight: () => null,
  ServerCrash: () => null,
  RefreshCw: () => null,
  Loader2: () => null,
  Zap: () => null,
  Ban: () => null,
  X: () => null,
  Check: () => null,
  Clock: () => null,
  Copy: () => null,
  Pencil: () => null,
  Settings: () => null,
  Play: () => null,
}));

// The type glyph comes from the shared connection-type map (#5622), covered by
// ConnectTypeIcon.test.tsx; stub it so this lucide mock stays minimal.
vi.mock("./ConnectTypeIcon", () => ({ ConnectTypeIcon: () => null }));
// The network step's glyph comes from the shared tool-icon map (#8177),
// covered by networkToolIcon's own tests; stub it like the type glyph.
vi.mock("@/components/NetworkTools/networkToolIcon", () => ({ networkToolIcon: () => () => null }));

const TAB_ID = "tab-test";
const PANEL_ID = "panel-test";

// The connect flag is sourced purely from the projected `session-lifecycle`
// region (#2205), so seed a `connecting` session there rather than the removed
// `appStore.terminalConnecting` slice. Installed file-wide (the other lifecycle
// states — spawn error, waiting-for-agent, auto-retry, reattaching — keep their
// own `appStore` slices and simply leave the region empty).
const harness = installSessionLifecycleHarness();

/** Seed a `connecting` projected session for the tab under test (flush after render). */
function seedConnecting(tabId: string = TAB_ID): void {
  harness.transport.setSession(tabId, connecting());
}

function resetStore() {
  useAppStore.setState({
    terminalSpawnErrors: {},
    terminalSpawnErrorKinds: {},
    terminalAutoRetryCount: {},
    terminalAutoRetryNextAt: {},
    terminalWaitingForAgent: {},
    terminalRetryCounters: {},
    terminalReattaching: {},
    terminalStartContainerOnConnect: {},
  });
}

describe("TerminalConnectionOverlay — connecting state", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders spinner and Connecting heading when the region reports connecting", async () => {
    seedConnecting();
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    await flushSessionRegion();
    expect(container.textContent).toContain("Connecting");
    // One action while busy (#5068): Abort; the tab's own × closes the tab.
    expect(container.querySelector("[data-testid='terminal-connection-cancel-btn']")).toBeNull();
    expect(container.querySelector("[data-testid='terminal-connection-retry-btn']")).toBeNull();
  });

  it("is hidden when isVisible is false", async () => {
    seedConnecting();
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={false}
        />
      );
    });
    await flushSessionRegion();
    const el = container.querySelector("[data-testid='terminal-connection-overlay']");
    expect(el?.className).toContain("--hidden");
  });
});

describe("TerminalConnectionOverlay — abort action (keeps the tab)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows Abort as the only action while connecting (#5068)", async () => {
    seedConnecting();
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    await flushSessionRegion();
    expect(container.querySelector("[data-testid='terminal-connection-abort-btn']")).not.toBeNull();
    // No separate Cancel any more: the tab's own × closes the tab (#5068).
    expect(container.querySelector("[data-testid='terminal-connection-cancel-btn']")).toBeNull();
  });

  it("Abort calls abortTerminalConnect (not closeTab) while connecting", async () => {
    const abortFn = vi.fn();
    const closeFn = vi.fn();
    useAppStore.setState({
      abortTerminalConnect: abortFn,
      closeTab: closeFn,
    } as never);
    seedConnecting();
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    await flushSessionRegion();
    act(() => {
      (
        container.querySelector("[data-testid='terminal-connection-abort-btn']") as HTMLElement
      ).click();
    });
    expect(abortFn).toHaveBeenCalledWith(TAB_ID);
    expect(closeFn).not.toHaveBeenCalled();
  });

  it("offers Abort in the waiting-for-agent state", () => {
    useAppStore.setState({ terminalWaitingForAgent: { [TAB_ID]: "agent-1" } });
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    expect(container.querySelector("[data-testid='terminal-connection-abort-btn']")).not.toBeNull();
  });

  it("offers Abort in the auto-retrying state", () => {
    useAppStore.setState({ terminalAutoRetryCount: { [TAB_ID]: 2 } });
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    expect(container.querySelector("[data-testid='terminal-connection-abort-btn']")).not.toBeNull();
  });
});

describe("TerminalConnectionOverlay — Retry now (skip the wait)", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("waiting-for-agent Retry now fires retryTerminalSpawn immediately", () => {
    const retryFn = vi.fn();
    useAppStore.setState({
      terminalWaitingForAgent: { [TAB_ID]: "agent-1" },
      retryTerminalSpawn: retryFn,
    } as never);
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    act(() => {
      (
        container.querySelector("[data-testid='terminal-connection-retry-now-btn']") as HTMLElement
      ).click();
    });
    expect(retryFn).toHaveBeenCalledWith(TAB_ID);
  });

  it("auto-retrying Retry now fires reconnectTerminal immediately", () => {
    const reconnectFn = vi.fn();
    useAppStore.setState({
      terminalAutoRetryCount: { [TAB_ID]: 2 },
      reconnectTerminal: reconnectFn,
    } as never);
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    act(() => {
      (
        container.querySelector("[data-testid='terminal-connection-retry-now-btn']") as HTMLElement
      ).click();
    });
    expect(reconnectFn).toHaveBeenCalledWith(TAB_ID);
  });
});

describe("TerminalConnectionOverlay — auto-retrying state", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows attempt number when autoRetryCount > 0", () => {
    useAppStore.setState({ terminalAutoRetryCount: { [TAB_ID]: 3 } });
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    // The shared reconnect policy's label (#5397): retry 3 of 10, attempt running.
    expect(container.textContent).toContain("Attempt 3 of 10");
    expect(
      container.querySelector("[data-testid='terminal-connection-elapsed']")?.textContent
    ).toMatch(/^Attempt 3 of 10 · \d+s elapsed$/);
    expect(container.querySelector("[data-testid='terminal-connection-retry-btn']")).toBeNull();
    expect(container.querySelector("[data-testid='terminal-connection-abort-btn']")).not.toBeNull();
    expect(container.querySelector("[data-testid='terminal-connection-cancel-btn']")).toBeNull();
  });

  it("counts down the shared-policy backoff window before the next attempt (#5397)", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      useAppStore.setState({
        terminalAutoRetryCount: { [TAB_ID]: 2 },
        terminalAutoRetryNextAt: { [TAB_ID]: Date.now() + 4_000 },
        terminalSpawnErrors: { [TAB_ID]: "session limit reached" },
      });
      act(() => {
        root.render(
          <TerminalConnectionOverlay
            tabId={TAB_ID}
            panelId={PANEL_ID}
            tabTitle="my-server"
            isVisible={true}
          />
        );
      });
      const time = () =>
        container.querySelector("[data-testid='terminal-connection-elapsed']")?.textContent;
      expect(time()).toBe("Attempt 2 of 10 · next try in 4s");
      // Why the wait: the previous attempt's failure.
      expect(container.textContent).toContain("Last attempt: session limit reached");
      act(() => vi.advanceTimersByTime(1_000));
      expect(time()).toBe("Attempt 2 of 10 · next try in 3s");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("TerminalConnectionOverlay — reattaching state", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows Restoring session spinner when terminalReattaching is true", () => {
    useAppStore.setState({ terminalReattaching: { [TAB_ID]: true } });
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    expect(container.textContent).toContain("Restoring session");
    // No cancel button — user cannot interrupt a buffer fetch
    expect(container.querySelector("[data-testid='terminal-connection-cancel-btn']")).toBeNull();
    expect(container.querySelector("[data-testid='terminal-connection-retry-btn']")).toBeNull();
  });

  it("reattaching takes priority over waiting-for-agent", () => {
    useAppStore.setState({
      terminalReattaching: { [TAB_ID]: true },
      terminalWaitingForAgent: { [TAB_ID]: "agent-1" },
    });
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    expect(container.textContent).toContain("Restoring session");
    expect(container.textContent).not.toContain("Waiting for the agent");
  });
});

describe("TerminalConnectionOverlay — waiting-for-agent state", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the waiting message with Retry now and Abort when terminalWaitingForAgent is set", () => {
    useAppStore.setState({ terminalWaitingForAgent: { [TAB_ID]: "agent-1" } });
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    expect(container.textContent).toContain("Waiting for the agent");
    expect(container.querySelector("[data-testid='terminal-connection-retry-btn']")).toBeNull();
    expect(container.querySelector("[data-testid='terminal-connection-abort-btn']")).not.toBeNull();
    expect(container.querySelector("[data-testid='terminal-connection-cancel-btn']")).toBeNull();
  });

  it("waiting-for-agent takes priority over auto-retrying", () => {
    useAppStore.setState({
      terminalWaitingForAgent: { [TAB_ID]: "agent-1" },
      terminalAutoRetryCount: { [TAB_ID]: 5 },
    });
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    expect(container.textContent).toContain("Waiting for the agent");
  });
});

describe("TerminalConnectionOverlay — failed state", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows error box and Retry + Cancel when spawn error is set", () => {
    useAppStore.setState({ terminalSpawnErrors: { [TAB_ID]: "connection refused" } });
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    expect(container.textContent).toContain("Connection failed");
    expect(container.textContent).toContain("connection refused");
    expect(container.querySelector("[data-testid='terminal-connection-retry-btn']")).not.toBeNull();
    expect(
      container.querySelector("[data-testid='terminal-connection-cancel-btn']")
    ).not.toBeNull();
  });

  /** Render a failed tab with the given message, typed kind, and session type. */
  async function renderFailure(
    message: string,
    kind: ConnectionErrorKind | undefined,
    sessionType: string,
    containerName?: string,
    containerRuntime?: string,
    composeService?: string
  ): Promise<string> {
    // Later calls re-render an already-mounted overlay, so the store update is in act.
    act(() => {
      useAppStore.setState({
        terminalSpawnErrors: { [TAB_ID]: message },
        terminalSpawnErrorKinds: kind ? { [TAB_ID]: kind } : {},
      });
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
          sessionType={sessionType}
          containerName={containerName}
          containerRuntime={containerRuntime}
          composeService={composeService}
        />
      );
    });
    await flushAsync();
    return container.textContent ?? "";
  }

  it("shows the SSH agent hint for the agent-auth kind", async () => {
    expect(await renderFailure("Agent auth failed: x", "agent-auth", "ssh")).toContain(
      "SSH agent not ready"
    );
  });

  it("shows the timeout hint for the timeout kind", async () => {
    expect(await renderFailure("connection timed out", "timeout", "ssh")).toContain("timed out");
  });

  // Regression for #2088: an SSH connect timeout must give SSH-appropriate,
  // reachability-focused guidance — it must NOT tell the user to check "the
  // agent binary" (that hint belongs to agent connections, and a timeout means
  // the transport never connected in the first place).
  it("gives an SSH-appropriate timeout hint, not the agent-binary one", async () => {
    const text = await renderFailure("Connection timed out after 45s", "timeout", "ssh");
    expect(text).not.toContain("agent binary");
    expect(text).toContain("SSH");
    expect(text).toContain("reachable");
  });

  it("gives a telnet timeout hint free of any agent-binary mention", async () => {
    const text = await renderFailure(
      "TCP connect failed: connection timed out",
      "timeout",
      "telnet"
    );
    expect(text).not.toContain("agent binary");
    expect(text).toContain("reachable");
  });

  // #2088: the SSH ssh-agent hint (remedy: start ssh-agent) is SSH-specific and
  // must not leak onto other backends even with the agent-auth kind.
  it("does not show the SSH-agent hint on a non-SSH backend", async () => {
    expect(await renderFailure("Agent auth failed", "agent-auth", "telnet")).not.toContain(
      "SSH agent not ready"
    );
  });

  /** The raw-error box that leads a screen without a hint-led layout. */
  const rawErrorBox = () => container.querySelector(".ui-connect-progress__error");
  const detailsText = () =>
    container.querySelector("[data-testid='terminal-connection-error-details']")?.textContent;

  // #7900: a timed-out connect leads with its hint like every other failure;
  // the raw "timed out after 30s" text is not a red box above it but behind
  // Details.
  it("keeps a timeout's raw text behind Details, not in the error box", async () => {
    const raw = "Connection timed out after 30s";
    const text = await renderFailure(raw, "timeout", "ssh");
    expect(text).toContain("Timed out");
    expect(text).toContain("reachable");
    expect(rawErrorBox()).toBeNull();
    expect(detailsText()).toContain(raw);
  });

  // #6631: a missing serial port names itself and leads with the hint; the
  // OS text stays behind Details.
  it("names a missing serial port and keeps the raw text behind Details", async () => {
    const raw = "Serial port “/dev/ttyUSB0” not found";
    const text = await renderFailure(raw, "not-found", "serial");
    expect(text).toContain("Serial port not found");
    expect(text).not.toContain("Connection failed");
    expect(text).toContain("Check that the device is plugged in");
    expect(rawErrorBox()).toBeNull();
    expect(detailsText()).toContain(raw);
  });

  // #3784, #6631: a missing container names itself, leads with the hint and
  // keeps the 404 text behind Details; the hint never says "is running", which
  // is the stopped-container screen's fact.
  it("names a missing container and keeps the raw text behind Details", async () => {
    const raw =
      "Container “missing-web” was not found or is not accessible: Docker responded with status code 404: No such container: missing-web";
    const text = await renderFailure(raw, "not-found", "docker", "missing-web");
    expect(text).toContain("Container not found");
    expect(text).not.toContain("Connection failed");
    expect(text).toContain("No container named “missing-web” exists.");
    expect(text).not.toContain("is running");
    expect(text).not.toContain("Serial port not found");
    expect(rawErrorBox()).toBeNull();
    expect(detailsText()).toContain(raw);
  });

  it("gives a Compose service's missing container the unnamed hint (#3784)", async () => {
    const text = await renderFailure(
      "No container belongs to Compose service “shop/web”",
      "not-found",
      "docker"
    );
    expect(text).toContain("Container not found");
    expect(text).toContain("No container with this name exists.");
  });

  // #6749: a local shell that cannot start says so in shell wording and
  // names the program; the raw spawn text stays behind Details.
  it("heads a missing local shell 'Couldn't start the shell' and names it", async () => {
    const raw = "The shell program /opt/foo/mysh was not found";
    act(() => {
      useAppStore.setState({
        terminalSpawnErrors: { [TAB_ID]: raw },
        terminalSpawnErrorKinds: { [TAB_ID]: "not-found" },
      });
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="Local"
          isVisible={true}
          sessionType="local"
          shellProgram="/opt/foo/mysh"
          connectionId="conn-1"
        />
      );
    });
    await flushAsync();
    const text = container.textContent ?? "";
    expect(text).toContain("Couldn't start the shell");
    expect(text).not.toContain("Connection failed");
    expect(text).toContain(
      "termiHub could not find /opt/foo/mysh. Check the Shell setting of this connection."
    );
    expect(rawErrorBox()).toBeNull();
    expect(detailsText()).toContain(raw);
  });

  it("points an unsaved terminal's default shell at Settings (#6749)", async () => {
    const text = await renderFailure("The shell program zsh was not found", "not-found", "local");
    expect(text).toContain("Couldn't start the shell");
    expect(text).toContain("Check the default shell in Settings ▸ General.");
  });

  // #6757: the default shell's fix is in Settings, one click away.
  it("opens Settings on the default shell when the default shell cannot start", async () => {
    const openSettingsTab = vi.fn();
    useAppStore.setState({ openSettingsTab });
    await renderFailure("The shell program zsh was not found", "not-found", "local");
    const button = container.querySelector<HTMLButtonElement>(
      "[data-testid=terminal-connection-open-settings-btn]"
    );
    expect(button?.textContent).toBe("Open Settings");
    act(() => button?.click());
    expect(openSettingsTab).toHaveBeenCalledWith({ category: "general", section: "default-shell" });
  });

  it("offers no Settings link for a saved connection's own shell (#6757)", async () => {
    act(() => {
      useAppStore.setState({
        terminalSpawnErrors: { [TAB_ID]: "The shell program /opt/foo/mysh was not found" },
        terminalSpawnErrorKinds: { [TAB_ID]: "not-found" },
      });
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="Local"
          isVisible={true}
          sessionType="local"
          shellProgram="/opt/foo/mysh"
          connectionId="conn-1"
        />
      );
    });
    await flushAsync();
    expect(
      container.querySelector("[data-testid=terminal-connection-open-settings-btn]")
    ).toBeNull();
    expect(container.querySelector("[data-testid=terminal-connection-edit-btn]")).not.toBeNull();
    // Other backends never get it.
    await renderFailure("No such file or directory", "not-found", "serial");
    expect(
      container.querySelector("[data-testid=terminal-connection-open-settings-btn]")
    ).toBeNull();
  });

  // #6757: WSL and a shell exec'd into an existing container start a shell,
  // they do not connect; a missing container and a new container keep theirs.
  it("heads a WSL or Docker exec start failure 'Couldn't start the shell'", async () => {
    for (const [type, container] of [
      ["wsl", undefined],
      ["docker", "web"],
    ] as const) {
      const text = await renderFailure("exec failed", "other", type, container);
      expect(text).toContain("Couldn't start the shell");
      expect(text).not.toContain("Connection failed");
    }
    expect(await renderFailure("run failed", "other", "docker")).toContain("Connection failed");
    expect(await renderFailure("No such container", "not-found", "docker", "web")).not.toContain(
      "Couldn't start the shell"
    );
  });

  // Without a curated hint the raw text is all there is, so it stays in view.
  it("keeps the generic layout for a not-found failure on other backends", async () => {
    const text = await renderFailure("No such file or directory", "not-found", "ssh");
    expect(text).toContain("Connection failed");
    expect(rawErrorBox()?.textContent).toContain("No such file or directory");
  });

  it("says a stopped container is not running and how to start it (#6588)", async () => {
    const text = await renderFailure("Container “web” is not running", "not-running", "docker");
    expect(text).toContain("Container not running");
    expect(text).toContain("termiHub can start it");
    // The raw text stays reachable behind Details.
    expect(
      container.querySelector("[data-testid='terminal-connection-error-details']")?.textContent
    ).toContain("Container “web” is not running");
  });

  it("says Docker is not running when the runtime is unreachable (#6588)", async () => {
    const raw =
      "Selected runtime is Docker but the daemon at unix:///var/run/docker.sock is unreachable: x";
    const text = await renderFailure(raw, "runtime-unavailable", "docker", undefined, "docker");
    expect(text).toContain("Docker is not running");
    expect(text).toContain("termiHub can't reach Docker. Start Docker, then retry.");
    expect(text).not.toContain("Connection failed");
    expect(
      container.querySelector("[data-testid='terminal-connection-error-details']")?.textContent
    ).toContain(raw);
  });

  // #8755: the type chip names the runtime the connection runs on, as the
  // heading does: never a Docker chip under "Podman is not running".
  it("names Podman in the type chip of a Podman connection (#8755)", async () => {
    const chip = () =>
      [...container.querySelectorAll(".ui-connect-progress__meta .ui-chip__label")].map(
        (el) => el.textContent
      )[0];
    const raw = "Selected runtime is Podman but the socket at unix:///x is unreachable: y";
    const text = await renderFailure(raw, "runtime-unavailable", "docker", "web", "podman");
    expect(text).toContain("Podman is not running");
    expect(chip()).toBe("Podman");
    await renderFailure(raw, "runtime-unavailable", "docker", "web", "docker");
    expect(chip()).toBe("Docker");
  });

  // #6993: the failure screen offers to start a stopped container it attaches to.
  describe("Start container and connect (#6993)", () => {
    const startBtn = () =>
      container.querySelector<HTMLButtonElement>(
        "[data-testid='terminal-connection-start-container-btn']"
      );
    const retryBtn = () =>
      container.querySelector<HTMLButtonElement>("[data-testid='terminal-connection-retry-btn']");

    it("makes starting the container the primary action, Retry secondary", async () => {
      const text = await renderFailure(
        "Container “web” is not running",
        "not-running",
        "docker",
        "web"
      );
      expect(text).toContain("The container web exists but is stopped.");
      expect(startBtn()?.textContent).toContain("Start container and connect");
      expect(startBtn()?.className).toContain("primary");
      expect(retryBtn()?.className).toContain("secondary");
    });

    it("is not offered without a named container or for another failure", async () => {
      await renderFailure("Container is not running", "not-running", "docker");
      expect(startBtn()).toBeNull();
      await renderFailure("x", "runtime-unavailable", "docker", "web", "docker");
      expect(startBtn()).toBeNull();
    });

    it("starts the container and connects on click", async () => {
      const startFn = vi.fn();
      act(() => useAppStore.setState({ startContainerAndConnect: startFn }));
      await renderFailure("Container “web” is not running", "not-running", "docker", "web");
      act(() => startBtn()?.click());
      expect(startFn).toHaveBeenCalledWith(TAB_ID);
    });

    // #9503: a stopped Compose service is not "not found": it is headed as a
    // stopped service and offered "Start service and connect".
    it("offers to start a stopped Compose service", async () => {
      const startFn = vi.fn();
      act(() => useAppStore.setState({ startContainerAndConnect: startFn }));
      const text = await renderFailure(
        "Compose service “shop/web” is not running (1 stopped)",
        "not-running",
        "docker",
        undefined,
        "docker",
        "shop/web"
      );
      expect(text).toContain("Compose service not running");
      expect(text).not.toContain("Container not found");
      expect(text).toContain("The Compose service shop/web exists but is stopped.");
      expect(startBtn()?.textContent).toContain("Start service and connect");
      expect(startBtn()?.className).toContain("primary");
      expect(retryBtn()?.className).toContain("secondary");
      act(() => startBtn()?.click());
      expect(startFn).toHaveBeenCalledWith(TAB_ID);
    });

    it("shows a refused service start on the start-failed screen", async () => {
      const raw = "Could not start Compose service “shop/web”: port is already allocated";
      act(() => useAppStore.setState({ terminalStartContainerOnConnect: { [TAB_ID]: true } }));
      const text = await renderFailure(
        raw,
        "not-running",
        "docker",
        undefined,
        "docker",
        "shop/web"
      );
      expect(text).toContain("Couldn't start the container");
      expect(rawErrorBox()?.textContent).toContain("port is already allocated");
      expect(startBtn()).not.toBeNull();
    });

    it("says the start failed and shows the engine's reply inline", async () => {
      const raw = "Could not start container “web”: port 8080 is already allocated";
      act(() => useAppStore.setState({ terminalStartContainerOnConnect: { [TAB_ID]: true } }));
      const text = await renderFailure(raw, "not-running", "docker", "web");
      expect(text).toContain("Couldn't start the container");
      expect(text).not.toContain("Container not running");
      expect(rawErrorBox()?.textContent).toContain("port 8080 is already allocated");
      expect(detailsText()).toBeUndefined();
      // Starting again stays on offer.
      expect(startBtn()).not.toBeNull();
    });
  });

  it("shows serial permission hint for serial sessionType", async () => {
    const text = await renderFailure("Permission denied on “/dev/ttyUSB0”", "permission", "serial");
    expect(text).toContain("Permission denied");
    expect(text).toContain("dialout");
  });

  // Regression for #1830: the fix command and its guidance appear exactly once,
  // in the hint panel. The backend message states only the fact, so
  // the raw error box is shown verbatim — no em-dash split.
  it("does not duplicate the serial permission remediation command", async () => {
    const command = "sudo usermod -aG dialout $USER";
    const text = await renderFailure("Permission denied on “COM7”", "permission", "serial");
    expect(text.split(command).length - 1).toBe(1);
    expect(text).toContain("Permission denied on “COM7”");
    expect(text.split("dialout group").length - 1).toBe(1);
  });

  it("shows serial busy hint for serial sessionType", async () => {
    expect(
      await renderFailure("Serial port “/dev/ttyUSB0” is already in use", "busy", "serial")
    ).toContain("Another program is using this port");
  });

  it("shows an auth hint for the auth kind on SSH", async () => {
    expect(await renderFailure("Authentication failed", "auth", "ssh")).toContain(
      "rejected the sign-in"
    );
  });

  it("does not show serial hint for non-serial sessionType", async () => {
    expect(await renderFailure("No such file or directory", "not-found", "ssh")).not.toContain(
      "Serial port not found"
    );
  });

  // Hints are selected from the typed kind, never from the message.
  // A German (OS-localized) message still gets the right hint…
  it("selects the hint from the kind for a non-English message", async () => {
    const busy = await renderFailure(
      "Der serielle Anschluss 'COM3' wird bereits verwendet",
      "busy",
      "serial"
    );
    expect(busy).toContain("Another program is using this port.");
    const denied = await renderFailure(
      "Zugriff verweigert auf '/dev/ttyUSB0'",
      "permission",
      "serial"
    );
    expect(denied).toContain("dialout");
    const timeout = await renderFailure("Zeitüberschreitung der Verbindung", "timeout", "ssh");
    expect(timeout).toContain("before the SSH session was established");
  });

  // …and English text that used to trigger a hint by substring match shows
  // none without a typed kind. The message is also displayed whole: nothing is
  // split off at an em dash.
  it("shows no hint for hint-like English text without a kind", async () => {
    const serial = await renderFailure(
      "Permission denied on “COM7” — something busy not found timed out",
      undefined,
      "serial"
    );
    expect(serial).not.toContain("dialout");
    expect(serial).not.toContain("Serial port not found");
    expect(serial).not.toContain("Another program is using this port");
    expect(serial).toContain("Permission denied on “COM7” — something busy not found timed out");
    const ssh = await renderFailure("Agent auth failed: connection timed out", undefined, "ssh");
    expect(ssh).not.toContain("SSH agent not ready");
    expect(ssh).not.toContain("before the SSH session was established");
  });

  // #3751: an agent-hosted session's failure arrives as the agent's IPC
  // envelope. From a 0.18.0+ agent its `code` carries the typed kind, and the
  // tab's inner session type (read from the remote config) picks the family.
  it("shows the matching hint for an agent-hosted session's typed failure", async () => {
    // SplitView passes the remote config's inner `sessionType` (`readSessionType`).
    const sessionType = "serial";
    const failure = (code: string) =>
      parseBackendError({
        code,
        message: "Remote agent error: Spawn failed: Serial port “/dev/ttyUSB0” failed",
        details: null,
      });
    const busy = failure("busy");
    expect(
      await renderFailure(busy.message, connectionErrorKindFromCode(busy.code), sessionType)
    ).toContain("Another program is using this port");
    const missing = failure("not_found");
    expect(
      await renderFailure(missing.message, connectionErrorKindFromCode(missing.code), sessionType)
    ).toContain("Serial port not found");
    const timeout = failure("timeout");
    expect(
      await renderFailure(timeout.message, connectionErrorKindFromCode(timeout.code), "ssh")
    ).toContain("before the SSH session was established");
  });

  // An older agent sends no kind: the envelope code stays `remote_error` and
  // the overlay shows the message without a hint, exactly as before.
  it("shows no hint for an agent-hosted failure from an older agent", async () => {
    const old = parseBackendError({
      code: "remote_error",
      message: "Remote agent error: Daemon exited before its endpoint was ready",
      details: null,
    });
    const text = await renderFailure(old.message, connectionErrorKindFromCode(old.code), "serial");
    expect(text).toContain("Daemon exited before its endpoint was ready");
    expect(text).not.toContain("Another program is using this port");
    expect(text).not.toContain("Serial port not found");
    expect(text).not.toContain("dialout");
  });

  it("Retry button calls retryTerminalSpawn", () => {
    const retryFn = vi.fn();
    useAppStore.setState({
      terminalSpawnErrors: { [TAB_ID]: "error" },
      retryTerminalSpawn: retryFn,
    } as never);
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    act(() => {
      (
        container.querySelector("[data-testid='terminal-connection-retry-btn']") as HTMLElement
      ).click();
    });
    expect(retryFn).toHaveBeenCalledWith(TAB_ID);
  });

  it("Close tab calls closeTab with tabId and panelId", async () => {
    const closeFn = vi.fn();
    useAppStore.setState({
      closeTab: closeFn,
      terminalSpawnErrors: { [TAB_ID]: "Connection refused" },
    } as never);
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    await flushSessionRegion();
    act(() => {
      (
        container.querySelector("[data-testid='terminal-connection-cancel-btn']") as HTMLElement
      ).click();
    });
    expect(closeFn).toHaveBeenCalledWith(TAB_ID, PANEL_ID);
  });
});

describe("TerminalConnectionOverlay — elapsed time", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("shows an elapsed-time readout while connecting", async () => {
    seedConnecting();
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    await flushSessionRegion();
    // Starts at 0s.
    expect(container.textContent).toContain("0s");
    // Advances one second at a time.
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(container.textContent).toContain("3s");
  });

  it("surfaces a slow-connection hint once the connect drags on", async () => {
    seedConnecting();
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="my-server"
          isVisible={true}
        />
      );
    });
    await flushSessionRegion();
    // No hint early on.
    expect(container.textContent).not.toContain("Taking longer than usual");
    act(() => {
      vi.advanceTimersByTime(20000);
    });
    expect(container.textContent).toContain("Taking longer than usual");
  });
});
