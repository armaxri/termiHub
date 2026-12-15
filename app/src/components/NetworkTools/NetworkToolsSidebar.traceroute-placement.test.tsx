/**
 * Traceroute sits with the other tools aimed at another host (#6835): under
 * "Quick actions", right after "Ping host…", not under the section for this
 * computer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";
import { withTooltip } from "@/test/tooltip";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

/** The section (by its heading) that holds the element with `testId`. */
function sectionOf(testId: string): HTMLElement | null {
  const el = container.querySelector(`[data-testid="${testId}"]`);
  return el?.closest<HTMLElement>(".network-sidebar__section") ?? null;
}

function headingOf(section: HTMLElement | null): string | undefined {
  return section?.querySelector(".network-sidebar__section-title")?.textContent ?? undefined;
}

describe("NetworkToolsSidebar — traceroute placement (#6835)", () => {
  beforeEach(async () => {
    useAppStore.setState({ httpMonitors: [], openNetworkDiagnosticTab: vi.fn() });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("lists Traceroute under Quick actions, right after Ping host", () => {
    const section = sectionOf("network-quick-action-traceroute");
    expect(headingOf(section)).toBe("Quick actions");
    const tools = Array.from(
      section!.querySelectorAll<HTMLElement>('[data-testid^="network-quick-action-"]')
    ).map((el) => el.dataset.testid);
    const ping = tools.indexOf("network-quick-action-ping");
    expect(tools[ping + 1]).toBe("network-quick-action-traceroute");
  });

  it("keeps open ports alone under This computer", () => {
    const section = sectionOf("network-quick-action-open-ports");
    expect(headingOf(section)).toBe("This computer");
    expect(section!.querySelector('[data-testid="network-quick-action-traceroute"]')).toBeNull();
  });
});
