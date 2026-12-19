/**
 * A restored Ping tab comes back without a validation error (#8113).
 *
 * A restart restores a Ping tab from its saved `networkDiagnosticMeta`; the
 * panel mounts with the saved host, or with none when the tab never ran. An
 * untouched form must not open in an error state: "Host is required" shows
 * only once the user has edited the field.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { PingPanel } from "./PingPanel";

vi.mock("@/services/networkApi", () => ({
  networkPingStart: vi.fn(() => Promise.resolve("task-1")),
  networkPingStop: vi.fn(() => Promise.resolve()),
  onPingResult: vi.fn(() => Promise.resolve(() => {})),
  onPingComplete: vi.fn(() => Promise.resolve(() => {})),
  onPingError: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

let container: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function hostInput(): HTMLInputElement {
  return container.querySelector<HTMLInputElement>('[data-testid="ping-host"]')!;
}

function startButton(): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>('[data-testid="ping-start"]')!;
}

describe("PingPanel — restored tab (#8113)", () => {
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

  it("an untouched restored tab with no host shows no error, and Start waits for a host", async () => {
    await act(async () => {
      root.render(<PingPanel />);
    });
    expect(container.textContent).not.toContain("Host is required");
    expect(container.querySelector(".ui-field__msg")).toBeNull();
    expect(hostInput().getAttribute("aria-invalid")).not.toBe("true");
    expect(startButton().disabled).toBe(true);
  });

  it("a restored tab comes back with its host and no error", async () => {
    await act(async () => {
      root.render(<PingPanel prefillHost="db1.example.com" />);
    });
    expect(hostInput().value).toBe("db1.example.com");
    expect(container.textContent).not.toContain("Host is required");
    expect(startButton().disabled).toBe(false);
  });

  it("the error shows once the user edits the host to empty", async () => {
    await act(async () => {
      root.render(<PingPanel />);
    });
    await act(async () => setInputValue(hostInput(), "x"));
    await act(async () => setInputValue(hostInput(), ""));
    expect(container.textContent).toContain("Host is required");
  });
});
