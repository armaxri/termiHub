/**
 * The remote-agent editor's footer (#9358): the same Test, Cancel, Save and
 * Save and connect as every other connection editor. Test checks the agent's
 * SSH transport with the SSH Test and its inline result, saying the agent
 * itself was not checked; Save and connect saves the agent and connects it the
 * way the sidebar's Connect does.
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { flushAsync, flushMacrotask } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { currentAgentsView } from "@/store/agentsBridge";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { resetRuntimeCache } from "@/hooks/useAvailableRuntimes";
import { ConnectionEditor } from "./ConnectionEditor";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionEditorMeta } from "@/types/terminal";
import type { RemoteAgentDefinition } from "@/types/connection";
import { DEFAULT_AGENT_SETTINGS } from "@/types/connection";
import { builtinSshType } from "@/test/builtinSshType";

const toastFailure = vi.fn();

vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
      failure: (...args: unknown[]) => toastFailure(...args),
    },
  };
});

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const mockedInvoke = vi.mocked(invoke);

/** A saved agent reached with the local ssh-agent: neither Test nor connect prompts. */
const AGENT: RemoteAgentDefinition = {
  id: "agent-footer",
  name: "Lab Agent",
  config: { host: "lab.example.com", port: 22, username: "ops", authMethod: "agent" },
  connectionState: "disconnected",
  isExpanded: false,
  agentSettings: DEFAULT_AGENT_SETTINGS,
};

setupSettingsRegion();
setupConnectionsRegion();
setupAgentsRegion();

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      for (let j = 0; j < 6; j++) await Promise.resolve();
      await flushMacrotask();
    });
  }
}

async function render(meta: ConnectionEditorMeta) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ConnectionEditor tabId="tab-agent-footer" meta={meta} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flushAsync();
  await flush();
}

function q<T extends HTMLElement = HTMLButtonElement>(testId: string): T | null {
  return container.querySelector<T>(`[data-testid="${testId}"]`);
}

function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(testId: string) {
  await act(async () => {
    q(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  await flush();
}

/** The footer's action buttons, in DOM order, by test id (no still-needed links). */
function footerButtons(): string[] {
  const footer = q<HTMLElement>("connection-editor-actions")!;
  return Array.from(footer.querySelectorAll("button"))
    .map((b) => b.getAttribute("data-testid") ?? "")
    .filter((testId) => !testId.startsWith("connection-editor-still-needed-"));
}

function primaryButtons(): string[] {
  const footer = q<HTMLElement>("connection-editor-actions")!;
  return Array.from(footer.querySelectorAll("button.ui-btn--primary")).map(
    (b) => b.getAttribute("data-testid") ?? ""
  );
}

function invokeCalls(cmd: string): unknown[][] {
  return mockedInvoke.mock.calls.filter(([c]) => c === cmd);
}

let testResult: () => Promise<unknown> = () => Promise.resolve(undefined);

describe("ConnectionEditor — the remote-agent editor's footer (#9358)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    resetRuntimeCache();
    testResult = () => Promise.resolve(undefined);
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "test_connection") return testResult();
      if (cmd === "connect_agent") {
        return Promise.resolve({
          capabilities: {
            connectionTypes: [],
            maxSessions: 10,
            availableShells: [],
            availableSerialPorts: [],
            availableDockerImages: [],
          },
        });
      }
      return Promise.resolve(null);
    });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      // The agent signs in with the SSH type's fields (#10055).
      connectionTypes: [builtinSshType()],
      credentialStoreStatus: { mode: "none", status: "unlocked" },
    });
    seedConnectionsRegion({ connections: [] });
    seedAgentsRegion({ remoteAgents: [AGENT] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  describe("the footer", () => {
    it("a new agent has Test, Cancel, Save and a primary Save and connect on the right", async () => {
      await render({ connectionId: "new-remote-agent", folderId: null });
      expect(footerButtons()).toEqual([
        "connection-editor-test",
        "connection-editor-cancel",
        "connection-editor-save",
        "connection-editor-save-connect",
      ]);
      expect(primaryButtons()).toEqual(["connection-editor-save-connect"]);
    });

    it("editing an agent keeps Save primary, with Save and connect beside it", async () => {
      await render({ connectionId: AGENT.id, folderId: null });
      expect(footerButtons()).toEqual([
        "connection-editor-test",
        "connection-editor-cancel",
        "connection-editor-save-connect",
        "connection-editor-save",
      ]);
      expect(primaryButtons()).toEqual(["connection-editor-save"]);
    });
  });

  describe("Test", () => {
    it("tests the agent's SSH transport and says the agent is checked on connect", async () => {
      await render({ connectionId: AGENT.id, folderId: null });
      await click("connection-editor-test");

      const calls = invokeCalls("test_connection");
      expect(calls).toHaveLength(1);
      expect(calls[0][1]).toMatchObject({
        typeId: "ssh",
        settings: { host: "lab.example.com", port: 22, username: "ops", authMethod: "agent" },
      });
      // Neither starts nor installs the agent.
      expect(invokeCalls("connect_agent")).toHaveLength(0);
      const result = q<HTMLElement>("connection-editor-test-result")!;
      expect(result.getAttribute("data-kind")).toBe("success");
      expect(result.textContent).toContain(
        "Signed in as ops on lab.example.com:22. The agent is checked when you connect."
      );
      expect(result.textContent).toContain("Nothing was saved.");
      expect(invokeCalls("save_remote_agent")).toHaveLength(0);
    });

    it("shows a failure beside Test with Go to the field it points at", async () => {
      testResult = () => Promise.reject({ code: "dns", message: "no such host" });
      await render({ connectionId: AGENT.id, folderId: null });
      await click("connection-editor-test");

      const result = q<HTMLElement>("connection-editor-test-result")!;
      expect(result.getAttribute("data-kind")).toBe("error");
      const fix = q("connection-editor-test-fix")!;
      expect(fix.textContent).toBe("Go to Host");
      await act(async () => {
        fix.click();
        await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      });
      expect(document.activeElement?.getAttribute("data-testid")).toBe("field-host");
      expect(toastFailure).not.toHaveBeenCalled();
    });
  });

  describe("Save and connect", () => {
    it("saves a new agent and connects it", async () => {
      await render({ connectionId: "new-remote-agent", folderId: null });
      setValue(q<HTMLInputElement>("connection-editor-name-input")!, "Build Agent");
      setValue(q<HTMLInputElement>("field-host")!, "build.example.com");
      setValue(q<HTMLInputElement>("field-username")!, "builder");
      await flush();

      await click("connection-editor-save-connect");

      const saved = currentAgentsView().remoteAgents.find((a) => a.name === "Build Agent");
      expect(saved).toBeDefined();
      const connects = invokeCalls("connect_agent");
      expect(connects).toHaveLength(1);
      expect(connects[0][1]).toMatchObject({
        agentId: saved!.id,
        // A new agent signs in with an SSH key, as a new SSH connection does (#10055).
        config: { host: "build.example.com", username: "builder", authMethod: "key" },
      });
      expect(toastFailure).not.toHaveBeenCalled();
    });

    it("a failed connect says so in a toast with Show agent", async () => {
      mockedInvoke.mockImplementation((cmd) =>
        cmd === "connect_agent"
          ? Promise.reject({ code: "connection_refused", message: "refused" })
          : Promise.resolve(null)
      );
      await render({ connectionId: AGENT.id, folderId: null });
      await click("connection-editor-save-connect");

      expect(invokeCalls("connect_agent")).toHaveLength(1);
      expect(toastFailure).toHaveBeenCalledTimes(1);
      expect(toastFailure.mock.calls[0][0]).toMatchObject({
        link: { label: "Show agent" },
      });
    });
  });
});
