import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { TooltipProvider } from "@/components/ui";
import { RdpTrustSettings } from "./RdpTrustSettings";
import { formatCalendarDate } from "@/utils/formatters";

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: { success: vi.fn(), error: vi.fn(), failure: vi.fn(), info: vi.fn() },
  };
});

const mockedInvoke = vi.mocked(invoke);

type TrustList = {
  host: string;
  fingerprints: string[];
  keys?: { fingerprint: string; subject: string | null; added_at: string | null }[];
}[];

/** Route the two RDP trust commands; default to an empty list. */
function setup(list: TrustList = []) {
  mockedInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "rdp_trust_list") return list;
    if (cmd === "rdp_trust_forget") return true;
    return undefined;
  });
}

let container: HTMLDivElement;
let root: Root;

/** Render and flush the mount-time load effect. */
async function render(props: { visibleFields?: Set<string> } = {}) {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <RdpTrustSettings {...props} />
      </TooltipProvider>
    );
  });
}

function query(testId: string): Element | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function buttonByLabel(label: string): HTMLButtonElement | null {
  return container.querySelector(`button[aria-label="${label}"]`);
}

async function click(el: Element | null) {
  await act(async () => {
    el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("RdpTrustSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("shows the empty state when nothing is remembered", async () => {
    setup([]);
    await render();
    expect(query("rdp-trust-empty")?.querySelector(".ui-empty__title")?.textContent).toBe(
      "No remembered RDP certificates yet"
    );
    expect(mockedInvoke).toHaveBeenCalledWith("rdp_trust_list");
  });

  it("lists remembered hosts and their fingerprints", async () => {
    setup([
      { host: "server.example:3389", fingerprints: ["sha256:AA:BB", "sha256:CC:DD"] },
      { host: "other:3389", fingerprints: ["sha256:11:22"] },
    ]);
    await render();
    const hosts = container.querySelectorAll('[data-testid="rdp-trust-host"]');
    expect(hosts).toHaveLength(2);
    expect(container.textContent).toContain("server.example:3389");
    expect(container.textContent).toContain("sha256:AA:BB");
    expect(container.textContent).toContain("sha256:CC:DD");
    expect(container.textContent).toContain("other:3389");
  });

  it("forgets a single fingerprint and removes it from the list", async () => {
    setup([{ host: "server.example:3389", fingerprints: ["sha256:AA:BB", "sha256:CC:DD"] }]);
    await render();

    await click(buttonByLabel("Forget certificate sha256:AA:BB for server.example:3389"));

    expect(mockedInvoke).toHaveBeenCalledWith("rdp_trust_forget", {
      host: "server.example:3389",
      fingerprint: "sha256:AA:BB",
    });
    expect(container.textContent).not.toContain("sha256:AA:BB");
    expect(container.textContent).toContain("sha256:CC:DD");
  });

  it("dropping a host's last fingerprint removes the host", async () => {
    setup([{ host: "server.example:3389", fingerprints: ["sha256:AA:BB"] }]);
    await render();

    await click(buttonByLabel("Forget certificate sha256:AA:BB for server.example:3389"));

    expect(container.querySelectorAll('[data-testid="rdp-trust-host"]')).toHaveLength(0);
    expect(query("rdp-trust-empty")).not.toBeNull();
  });

  it("forgets a whole host without a fingerprint argument", async () => {
    setup([{ host: "server.example:3389", fingerprints: ["sha256:AA:BB", "sha256:CC:DD"] }]);
    await render();

    await click(buttonByLabel("Forget all remembered certificates for server.example:3389"));

    expect(mockedInvoke).toHaveBeenCalledWith("rdp_trust_forget", {
      host: "server.example:3389",
      fingerprint: null,
    });
    expect(container.querySelectorAll('[data-testid="rdp-trust-host"]')).toHaveLength(0);
  });
  it("shows the date each certificate was trusted (#8656)", async () => {
    const addedAt = "2026-12-08T10:00:00Z";
    setup([
      {
        host: "server.example:3389",
        fingerprints: ["sha256:AA:BB"],
        keys: [{ fingerprint: "sha256:AA:BB", subject: null, added_at: addedAt }],
      },
    ]);
    await render();
    const details = container.querySelectorAll('[data-testid="rdp-trust-key-detail"]');
    expect(details).toHaveLength(1);
    expect(details[0].textContent).toBe(`trusted on ${formatCalendarDate(addedAt)}`);
  });

  it("shows no detail line for a certificate trusted before details were recorded", async () => {
    setup([
      {
        host: "server.example:3389",
        fingerprints: ["sha256:AA:BB", "sha256:CC:DD"],
        keys: [
          { fingerprint: "sha256:AA:BB", subject: null, added_at: null },
          { fingerprint: "sha256:CC:DD", subject: null, added_at: "not a date" },
        ],
      },
    ]);
    await render();
    expect(container.textContent).toContain("sha256:AA:BB");
    expect(query("rdp-trust-key-detail")).toBeNull();
    expect(container.textContent).not.toContain("Invalid date");
  });

  it("shows the certificate subject before the date, as SSH shows the key type", async () => {
    const addedAt = "2026-11-02T16:40:00Z";
    setup([
      {
        host: "server.example:3389",
        fingerprints: ["sha256:AA:BB", "sha256:CC:DD"],
        keys: [
          { fingerprint: "sha256:AA:BB", subject: "CN=server.example", added_at: addedAt },
          { fingerprint: "sha256:CC:DD", subject: "CN=old.example", added_at: null },
        ],
      },
    ]);
    await render();
    const details = container.querySelectorAll('[data-testid="rdp-trust-key-detail"]');
    expect(Array.from(details, (d) => d.textContent)).toEqual([
      `CN=server.example · trusted on ${formatCalendarDate(addedAt)}`,
      "CN=old.example",
    ]);
  });

  it("renders a list from a backend without certificate details", async () => {
    setup([{ host: "server.example:3389", fingerprints: ["sha256:AA:BB"] }]);
    await render();
    expect(container.textContent).toContain("sha256:AA:BB");
    expect(query("rdp-trust-key-detail")).toBeNull();
  });
});
