/**
 * The session-end and reconnect strips say a failure the way the connect
 * screen does (#8496): the same cause presentation (hint + "Details"), the
 * same Edit connection / Ping host / Look up host for the same backend error
 * code, and "Press Enter to …" wherever Enter runs the strip's action.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn(() => Promise.resolve()),
}));

import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { withTooltip } from "@/test/tooltip";
import {
  authFailed,
  disconnected,
  failed,
  flushSessionRegion,
  installSessionLifecycleHarness,
  reconnecting,
  sessionLost,
  withExit,
} from "@/test/sessionLifecycleRegionTestHarness";
import type { ProjectedSessionLifecycle } from "@/store/sessionBridge";
import type { TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { useAppStore } from "@/store/appStore";
import { connectionErrorKindFromCode } from "@/utils/connectionErrorHints";
import { ENTER_TO_RECONNECT_HINT, ENTER_TO_RESTART_HINT, ENTER_TO_RETRY_HINT } from "./dropCopy";

const TAB = "tab-failure-actions";
const HOST = "build.example.com";
const CONNECTION = "conn-build";
const SSH = {
  type: "ssh",
  config: { host: HOST, port: 22, username: "ci", autoReconnect: true },
} as const;
const LOCAL = { type: "local", config: {} } as const;

/** Every backend code a terminal connect can fail with, and none. */
const CODES = [
  "refused",
  "unreachable",
  "dns",
  "timeout",
  "auth_failed",
  "permission_denied",
  "not_found",
  "busy",
  "host_key_untrusted",
  undefined,
] as const;

const harness = installSessionLifecycleHarness();
let container: HTMLDivElement;
let root: Root;

function seedTab(config: TerminalTab["config"], connectionId?: string) {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: TAB,
    sessionId: "sess-1",
    title: "Build Box",
    connectionType: config.type,
    contentType: "terminal",
    config,
    panelId: leafId,
    isActive: true,
    ...(connectionId ? { connectionId } : {}),
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

function q(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

async function showStrip(session: ProjectedSessionLifecycle) {
  harness.transport.setSession(TAB, session);
  act(() => root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} />)));
  await flushSessionRegion();
}

/** The connect screen's secondary actions for `code`. */
function connectScreenActions(code: string | undefined) {
  useAppStore.setState({
    terminalSpawnErrors: { [TAB]: "it failed" },
    terminalSpawnErrorKinds: { [TAB]: connectionErrorKindFromCode(code) },
  });
  act(() =>
    root.render(
      withTooltip(
        <TerminalConnectionOverlay
          tabId={TAB}
          panelId="panel"
          tabTitle="Build Box"
          isVisible={true}
          sessionType="ssh"
          target={HOST}
          connectionId={CONNECTION}
        />
      )
    )
  );
  const actions = {
    edit: q("terminal-connection-edit-btn") !== null,
    step: q("terminal-connection-network-step-btn")?.textContent ?? null,
  };
  act(() => root.render(<></>));
  useAppStore.setState({ terminalSpawnErrors: {}, terminalSpawnErrorKinds: {} });
  return actions;
}

function withCode(code: string | undefined, message: string): string {
  return code ? `[thub-code:${code}] ${message}` : message;
}

describe("session-end strips match the connect screen (#8496)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      openConnectionEditorTab: vi.fn(),
      openNetworkDiagnosticTab: vi.fn(),
      terminalSpawnErrors: {},
      terminalSpawnErrorKinds: {},
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each(CODES)("the give-up strip offers the connect screen's actions for %s", async (code) => {
    seedTab(SSH, CONNECTION);
    const expected = connectScreenActions(code);
    await showStrip(failed(withCode(code, `${HOST}:22: it failed`)));
    expect(q("terminal-disconnect-reconnect-btn")).not.toBeNull();
    expect(q("terminal-disconnect-edit-btn") !== null).toBe(expected.edit);
    expect(q("terminal-disconnect-network-step-btn")?.textContent ?? null).toBe(expected.step);
    // A strip has its own dismiss, so no Close tab.
    expect(container.textContent).not.toContain("Close tab");
  });

  it("offers Edit for a refused connect and Ping for a timeout", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip(failed(withCode("refused", `${HOST}:22: Connection refused`)));
    expect(q("terminal-disconnect-edit-btn")).not.toBeNull();
    expect(q("terminal-disconnect-network-step-btn")).toBeNull();

    await showStrip(failed(withCode("timeout", `${HOST}:22: timed out`)));
    expect(q("terminal-disconnect-network-step-btn")?.textContent).toBe("Ping host");
  });

  it("offers Edit as connection… for an unsaved connection (#10235)", async () => {
    seedTab(SSH);
    await showStrip(failed(withCode("refused", `${HOST}:22: Connection refused`)));
    expect(q("terminal-disconnect-edit-btn")?.textContent).toBe("Edit as connection…");
  });

  it("shows one cause presentation: hint, then the backend's words behind Details", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip(failed(withCode("refused", `${HOST}:22: Connection refused (os error 61)`)));
    const cause = q("terminal-disconnect-error-box");
    expect(cause?.classList.contains("terminal-failure-cause")).toBe(true);
    expect(cause?.textContent).toMatch(/nothing is accepting connections on this port/i);
    expect(q("terminal-connection-error-details")?.textContent).toContain(
      "Connection refused (os error 61)"
    );
    // The machine code marker never shows.
    expect(container.textContent).not.toContain("thub-code");
    expect(container.querySelector(".terminal-disconnect-overlay__error-box")).toBeNull();
  });

  it("says a rejected sign-in the same way", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip(authFailed("Permission denied (publickey,password)."));
    const cause = q("terminal-disconnect-error-box");
    expect(cause?.classList.contains("terminal-failure-cause")).toBe(true);
    expect(q("terminal-connection-error-details")).not.toBeNull();
  });

  it("says a lost session's cause the same way", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip(sessionLost("The agent restarted, so the shell it ran has ended."));
    const cause = q("terminal-session-lost-error-box");
    expect(cause?.classList.contains("terminal-failure-cause")).toBe(true);
    expect(cause?.textContent).toContain("The agent restarted");
    expect(container.querySelector(".terminal-disconnect-overlay__error-box")).toBeNull();
  });

  it("says a reconnect's last failed attempt the same way, with its actions", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip({
      ...reconnecting({ phase: "waiting", attempt: 2, delayMs: 30_000 }),
      lastAttemptError: withCode("refused", `${HOST}:22: Connection refused (os error 61)`),
    });
    const cause = q("terminal-reconnect-last-attempt-reason");
    expect(cause?.classList.contains("terminal-failure-cause")).toBe(true);
    expect(cause?.textContent).toMatch(/^Last attempt: /);
    expect(q("terminal-connection-error-details")?.textContent).toContain("os error 61");
    expect(q("terminal-reconnect-edit-btn")).not.toBeNull();
    expect(container.textContent).not.toContain("Close tab");
  });

  it("offers no Edit connection while reconnecting before any attempt failed", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip(reconnecting({ phase: "waiting", attempt: 0, delayMs: 30_000 }));
    expect(q("terminal-reconnect-edit-btn")).toBeNull();
  });
});

describe("every strip whose action Enter runs says so (#8496)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("the give-up strip says Press Enter to retry", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip(failed(withCode("refused", "refused")));
    expect(container.textContent).toContain(ENTER_TO_RETRY_HINT);
  });

  it("a dropped link and an exited process say their Enter action", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip({
      ...withExit(disconnected("unexpected"), { code: null, reason: "dropped" }),
      endCause: "remote_closed",
    });
    expect(container.textContent).toContain(ENTER_TO_RECONNECT_HINT);

    seedTab(LOCAL);
    await showStrip(withExit(disconnected("unexpected"), { code: 1, reason: "clean" }));
    expect(container.textContent).toContain(ENTER_TO_RESTART_HINT);
  });

  it("strips Enter does not act on make no Enter claim", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip(authFailed("Permission denied."));
    expect(container.textContent).not.toMatch(/Press Enter/);
  });

  it("Session lost says Enter starts a new shell, as its button does (#9117)", async () => {
    seedTab(SSH, CONNECTION);
    await showStrip(sessionLost("gone"));
    expect(container.textContent).toContain("Press Enter to start a new shell.");
  });
});
