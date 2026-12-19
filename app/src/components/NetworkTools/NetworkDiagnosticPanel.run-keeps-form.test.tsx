/**
 * Starting a run writes its host into the tab's prefill (#8113), which must not
 * remount the form (#8151): the remount reset the panel to idle and stopped the
 * run it had just started. A reused idle tab still takes a new prefill.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { networkPingStop } from "@/services/networkApi";
import type { NetworkDiagnosticMeta } from "@/types/terminal";
import { NetworkDiagnosticPanel } from "./NetworkDiagnosticPanel";

vi.mock("@/services/networkApi", () => {
  const unlisten = () => {};
  const onEvent = () => Promise.resolve(unlisten);
  return {
    networkPingStart: vi.fn(() => Promise.resolve("task-1")),
    networkPingStop: vi.fn(() => Promise.resolve()),
    onPingResult: vi.fn(onEvent),
    onPingComplete: vi.fn(onEvent),
    onPingError: vi.fn(onEvent),
  };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));
vi.mock("./NetworkToolRunLocation", () => ({ NetworkToolRunLocation: () => <div /> }));
vi.mock("./NetworkToolHistory", () => ({ NetworkToolHistory: () => null }));

let container: HTMLDivElement;
let root: Root;
let meta: NetworkDiagnosticMeta;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function render() {
  await act(async () => {
    root.render(withTooltip(<NetworkDiagnosticPanel tabId="tab-1" meta={meta} isVisible={true} />));
  });
  await flush();
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const host = () => q("ping-host") as HTMLInputElement;

function setValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  meta = { tool: "ping" };
  // The store's markNetworkToolRun: the tab has run and its prefill is the host.
  useAppStore.setState({
    setNetworkToolEdited: vi.fn(),
    markNetworkToolRun: vi.fn((_tabId: string, target: string) => {
      meta = { ...meta, hasRun: true, prefillHost: target.trim() };
    }),
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("a network tool run keeps its form (#8151)", () => {
  it("a started ping stays running when the run retitles its tab", async () => {
    await render();
    await act(async () => setValue(host(), "db1.example.com"));
    const form = q("ping-panel");
    await act(async () => {
      q("ping-start")!.click();
    });
    await flush();
    expect(meta).toMatchObject({ hasRun: true, prefillHost: "db1.example.com" });

    // The tab's new meta reaches the panel, as the store update does.
    await render();
    expect(q("ping-panel")).toBe(form);
    expect(q("ping-stop")).not.toBeNull();
    expect(q("ping-running")?.textContent).toBe("Pinging db1.example.com until stopped…");
    expect(networkPingStop).not.toHaveBeenCalled();
  });

  it("a reused idle tab still takes a new prefill", async () => {
    meta = { tool: "ping", prefillHost: "db1.example.com" };
    await render();
    expect(host().value).toBe("db1.example.com");

    meta = { tool: "ping", prefillHost: "gateway.lan" };
    await render();
    expect(host().value).toBe("gateway.lan");
  });
});
