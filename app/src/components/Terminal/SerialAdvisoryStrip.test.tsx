/**
 * #7497: ModemManager may take the first bytes of a serial port right after
 * it (re)connects. When the backend reports that for the tab's port, a note
 * above the terminal says so, links the serial guide's fix, and stays away for that
 * port once dismissed. The backend answer and the help link are mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { TabContent } from "@/types/terminal";
import type { SerialPortAdvisory } from "@/types/generated/SerialPortAdvisory";
import { checkA11y } from "@/test/axe";
import { recordSerialAdvisory, resetSerialAdvisories } from "@/store/serialAdvisoryStore";
import { TooltipProvider } from "@/components/ui";
import { openExternalUrl } from "@/services/openExternalUrl";
import { SerialAdvisoryStrip } from "./SerialAdvisoryStrip";

const ADVISORY: SerialPortAdvisory = { port: "/dev/ttyUSB0", prober: "ModemManager" };

const getAdvisory = vi.fn(
  (_sessionId: string): Promise<SerialPortAdvisory | null> => Promise.resolve(ADVISORY)
);

vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  getSerialAdvisory: (sessionId: string) => getAdvisory(sessionId),
}));

vi.mock("@/services/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/events")>()),
  onSerialAdvisory: () => Promise.resolve(() => {}),
}));

vi.mock("@/hooks/useAppInfo", () => ({
  loadAppInfo: () =>
    Promise.resolve({
      version: "0.5.0",
      gitHash: "abc1234",
      isDev: false,
      buildBranch: "main",
      buildCommitTime: null,
    }),
}));

function tab(id: string, sessionId: string, content: Partial<TabContent> = {}): TabContent {
  return {
    id,
    sessionId,
    title: "Serial",
    connectionType: "serial",
    contentType: "terminal",
    config: { type: "serial", config: { port: "/dev/ttyUSB0", baudRate: 115200 } },
    ...content,
  };
}

function seedTabs(...tabs: TabContent[]): void {
  useAppStore.setState({ tabContent: Object.fromEntries(tabs.map((t) => [t.id, t])) });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("SerialAdvisoryStrip (#7497)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    seedTabs(tab("t1", "s1"));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    resetSerialAdvisories();
    vi.clearAllMocks();
  });

  const strip = () => container.querySelector<HTMLElement>('[data-testid="serial-advisory-strip"]');
  const byId = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

  async function render(tabId = "t1"): Promise<void> {
    act(() =>
      root.render(
        <TooltipProvider>
          <SerialAdvisoryStrip tabId={tabId} />
        </TooltipProvider>
      )
    );
    await flush();
  }

  it("says ModemManager may swallow input right after connecting", async () => {
    await render();
    expect(getAdvisory).toHaveBeenCalledWith("s1");
    const text = strip()?.textContent ?? "";
    expect(text).toContain("ModemManager may swallow input right after connecting");
    expect(text).toContain("ModemManager runs on this computer and probes /dev/ttyUSB0");
    expect(byId("serial-advisory-docs-btn")?.textContent).toBe(
      "Show how to fix (opens in browser)"
    );
    expect(strip()?.dataset.variant).toBe("serial-advisory");
    // A live-session note, not taken for a disconnect notice.
    expect(container.querySelector('[data-testid="terminal-disconnect-overlay"]')).toBeNull();
    await checkA11y(container);
  });

  it("Show how to fix opens the serial guide's troubleshooting", async () => {
    await render();
    act(() => byId("serial-advisory-docs-btn")!.click());
    await flush();
    // The installed version's own serial guide (#9475).
    expect(openExternalUrl).toHaveBeenCalledWith(
      "https://github.com/armaxri/termiHub/blob/v0.5.0/docs/serial.md#serial-troubleshooting"
    );
  });

  it("renders nothing when nothing may probe the port", async () => {
    getAdvisory.mockResolvedValueOnce(null);
    await render();
    expect(strip()).toBeNull();
  });

  it("never asks for a tab that is not serial", async () => {
    seedTabs(tab("t1", "s1", { connectionType: "local", config: { type: "local", config: {} } }));
    await render();
    expect(getAdvisory).not.toHaveBeenCalled();
    expect(strip()).toBeNull();
  });

  it("names the agent's host for an agent-hosted serial session", async () => {
    seedTabs(
      tab("t1", "s1", {
        connectionType: "remote-session",
        config: {
          type: "remote-session",
          config: { agentId: "pi", sessionType: "serial", port: "/dev/ttyUSB0" },
        },
      })
    );
    await render();
    expect(strip()?.textContent).toContain("ModemManager runs on the agent's host");
  });

  it("dismissing hides it for that port, also in a later session", async () => {
    await render();
    act(() => byId("serial-advisory-dismiss-btn")!.click());
    await flush();
    expect(strip()).toBeNull();

    // A reconnect's new session on the same port stays quiet.
    act(() => root.unmount());
    root = createRoot(container);
    seedTabs(tab("t1", "s2"));
    await render();
    expect(getAdvisory).toHaveBeenCalledWith("s2");
    expect(strip()).toBeNull();
  });

  it("a dismissal on one port leaves another port's note", async () => {
    seedTabs(tab("t1", "s1"), tab("t2", "s2"));
    await render("t1");
    act(() => byId("serial-advisory-dismiss-btn")!.click());
    await flush();
    getAdvisory.mockResolvedValueOnce({ port: "/dev/ttyUSB1", prober: "ModemManager" });
    act(() => root.unmount());
    root = createRoot(container);
    await render("t2");
    expect(strip()?.textContent).toContain("/dev/ttyUSB1");
  });

  it("follows an agent's in-place reopen", async () => {
    getAdvisory.mockResolvedValueOnce(null);
    await render();
    expect(strip()).toBeNull();
    act(() => recordSerialAdvisory({ sessionId: "s1", advisory: ADVISORY }));
    expect(strip()).not.toBeNull();
    act(() => recordSerialAdvisory({ sessionId: "s1", advisory: null }));
    expect(strip()).toBeNull();
  });
});
