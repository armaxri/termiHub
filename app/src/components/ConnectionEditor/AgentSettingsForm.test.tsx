import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AgentSettingsForm } from "./AgentSettingsForm";
import { DEFAULT_AGENT_SETTINGS, AgentCapabilities, AgentSettings } from "@/types/connection";

let container: HTMLDivElement;
let root: Root;

function renderWith(settings: AgentSettings, onChange = vi.fn()) {
  act(() => {
    root.render(<AgentSettingsForm settings={settings} onChange={onChange} />);
  });
  return onChange;
}

/** Drive a controlled input the way a real keystroke would. */
function setValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function scrollbackInput(): HTMLInputElement {
  const el = Array.from(container.querySelectorAll(".settings-form__label")).find(
    (l) => l.textContent === "Background session scrollback buffer"
  );
  return el?.closest(".settings-form__field")?.querySelector("input") as HTMLInputElement;
}

describe("AgentSettingsForm — persistent scrollback buffer", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders the buffer size through the shared NumberInput primitive (#1453)", () => {
    renderWith({ ...DEFAULT_AGENT_SETTINGS, persistentScrollbackBufferSizeMb: 8 });
    expect(scrollbackInput().classList.contains("ui-input")).toBe(true);
    expect(scrollbackInput().type).toBe("number");
    expect(scrollbackInput().value).toBe("8");
  });

  it("editing to a valid size emits that number (#1453)", () => {
    const onChange = renderWith({ ...DEFAULT_AGENT_SETTINGS, persistentScrollbackBufferSizeMb: 8 });
    setValue(scrollbackInput(), "32");
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ persistentScrollbackBufferSizeMb: 32 })
    );
  });

  it("clearing the field leaves it blank without coercing to a default (#1453)", () => {
    const onChange = renderWith({ ...DEFAULT_AGENT_SETTINGS, persistentScrollbackBufferSizeMb: 8 });
    setValue(scrollbackInput(), "");
    // The cleared field reads blank...
    expect(scrollbackInput().value).toBe("");
    // ...and is never persisted as a silently-coerced default (previously `1`).
    for (const call of onChange.mock.calls) {
      expect(call[0].persistentScrollbackBufferSizeMb).not.toBe(1);
    }
  });
});

describe("AgentSettingsForm — Default shell by the agent's real state (#8518)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  type State = "connected" | "disconnected" | "connecting" | "reconnecting";
  function renderAgent(state: State | null, shells?: string[], onConnect = vi.fn()) {
    act(() => {
      root.render(
        <AgentSettingsForm
          settings={DEFAULT_AGENT_SETTINGS}
          onChange={vi.fn()}
          capabilities={
            shells ? ({ availableShells: shells } as unknown as AgentCapabilities) : undefined
          }
          agent={state ? { name: "lab", connectionState: state } : undefined}
          onConnect={onConnect}
        />
      );
    });
    return onConnect;
  }
  const q = (testId: string) => container.querySelector(`[data-testid="${testId}"]`);
  const shellField = () =>
    Array.from(container.querySelectorAll(".settings-form__label"))
      .find((l) => l.textContent === "Default shell")
      ?.closest(".settings-form__field") as HTMLElement;

  it("offers the listed shells of a connected agent, with no connect hint", () => {
    renderAgent("connected", ["/bin/bash", "/bin/zsh"]);
    expect(q("agent-settings-shell-offline")).toBeNull();
    expect(shellField().querySelector("input[type=text]")).toBeNull();
    expect(container.textContent).not.toContain("Connect");
  });

  it("tells a connected agent without a shell list to type one, never to connect", () => {
    renderAgent("connected", []);
    expect(q("agent-settings-shell-offline")).toBeNull();
    expect(shellField().textContent).toContain(
      "This agent lists no shells; type one or leave Auto-detect."
    );
    expect(container.textContent).not.toContain("Connect");
  });

  it("shows an offline agent the shared warning with a working Connect agent", () => {
    const onConnect = renderAgent("disconnected");
    const notice = q("agent-settings-shell-offline") as HTMLElement;
    expect(notice).not.toBeNull();
    expect(notice.classList).toContain("ui-pane-notice--warning");
    expect(notice.querySelector('[data-icon="warning"]')).not.toBeNull();
    expect(q("agent-settings-shell-offline-status")?.textContent).toBe("lab is offline.");
    const connect = q("agent-settings-shell-connect") as HTMLButtonElement;
    expect(connect.textContent).toBe("Connect agent");
    act(() => connect.click());
    expect(onConnect).toHaveBeenCalledTimes(1);
    // The text field is described by why it is free text.
    const input = shellField().querySelector("input[type=text]") as HTMLInputElement;
    const why = document.getElementById(input.getAttribute("aria-describedby")!);
    expect(why?.textContent).toBe("Connect the agent to list its shells.");
  });

  it("shows a connecting agent as busy, without Connect", () => {
    renderAgent("reconnecting");
    expect(q("agent-settings-shell-offline-status")?.textContent).toBe("Connecting to lab…");
    expect(q("agent-settings-shell-connect")).toBeNull();
  });

  it("keeps no text ⚠ or native title in the form, and titles in sentence case", () => {
    for (const state of ["disconnected", "connected", null] as const) {
      renderAgent(state, []);
      expect(container.textContent).not.toContain("⚠");
      expect(container.querySelector("[title]")).toBeNull();
    }
    const titles = Array.from(container.querySelectorAll(".settings-panel__category-title")).map(
      (h) => h.textContent
    );
    expect(titles).toContain("Session defaults");
    expect(titles).not.toContain("Session Defaults");
  });
});

describe("AgentSettingsForm — no inert controls (#9466)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows only the settings that take effect", () => {
    renderWith(DEFAULT_AGENT_SETTINGS);
    const labels = Array.from(container.querySelectorAll(".settings-form__label")).map(
      (l) => l.textContent
    );
    expect(labels).toEqual([
      "System monitoring",
      "File browser (SFTP)",
      "Docker sessions",
      "Default shell",
      "Starting directory",
      "Background session scrollback buffer",
      "Log level",
      "Verbose protocol tracing",
    ]);
  });
});

describe("AgentSettingsForm — feature switches (#9472)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const toggle = (label: string) =>
    container.querySelector(`[role="switch"][aria-label="${label}"]`) as HTMLButtonElement;

  it.each([
    ["System monitoring", "enableMonitoring"],
    ["File browser (SFTP)", "enableFileBrowser"],
    ["Docker sessions", "enableDocker"],
  ] as const)("%s shows its saved state and turns %s off", (label, key) => {
    const onChange = renderWith(DEFAULT_AGENT_SETTINGS);
    expect(toggle(label).getAttribute("aria-checked")).toBe("true");
    act(() => toggle(label).click());
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_AGENT_SETTINGS, [key]: false });
  });

  it("shows a switch that is off as off", () => {
    renderWith({ ...DEFAULT_AGENT_SETTINGS, enableDocker: false });
    expect(toggle("Docker sessions").getAttribute("aria-checked")).toBe("false");
  });
});

describe("AgentSettingsForm — diagnostics the agent applies (#9473)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function field(label: string): Element {
    const el = Array.from(container.querySelectorAll(".settings-form__label")).find(
      (l) => l.textContent === label
    );
    return el?.closest(".settings-form__field") as Element;
  }

  it("shows the stored log level", () => {
    renderWith({ ...DEFAULT_AGENT_SETTINGS, logLevel: "debug" });
    expect(field("Log level").textContent).toContain("Debug");
  });

  it("toggling Verbose protocol tracing emits the new value", () => {
    const onChange = renderWith({ ...DEFAULT_AGENT_SETTINGS, verboseTracing: false });
    const toggle = field("Verbose protocol tracing").querySelector(
      '[role="switch"]'
    ) as HTMLElement;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    act(() => toggle.click());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ verboseTracing: true }));
  });
});
