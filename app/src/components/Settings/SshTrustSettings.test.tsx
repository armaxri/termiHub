import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { TooltipProvider } from "@/components/ui";
import { SshTrustSettings, SSH_TRUST_FILTER_THRESHOLD } from "./SshTrustSettings";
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
  keys?: { fingerprint: string; key_type: string | null; added_at: string | null }[];
}[];

/** Route the two SSH trust commands; default to an empty list. */
function setup(list: TrustList = []) {
  mockedInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "ssh_trust_list") return list;
    if (cmd === "ssh_trust_forget") return true;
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
        <SshTrustSettings {...props} />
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

describe("SshTrustSettings", () => {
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
    expect(query("ssh-trust-empty")?.querySelector(".ui-empty__title")?.textContent).toBe(
      "No remembered SSH host keys yet"
    );
    expect(mockedInvoke).toHaveBeenCalledWith("ssh_trust_list");
  });

  it("lists remembered hosts and their fingerprints", async () => {
    setup([
      { host: "server.example:22", fingerprints: ["SHA256:AA/BB", "SHA256:CC/DD"] },
      { host: "other:2222", fingerprints: ["SHA256:11/22"] },
    ]);
    await render();
    const hosts = container.querySelectorAll('[data-testid="ssh-trust-host"]');
    expect(hosts).toHaveLength(2);
    expect(container.textContent).toContain("server.example:22");
    expect(container.textContent).toContain("SHA256:AA/BB");
    expect(container.textContent).toContain("SHA256:CC/DD");
    expect(container.textContent).toContain("other:2222");
  });

  it("forgets a single fingerprint and removes it from the list", async () => {
    setup([{ host: "server.example:22", fingerprints: ["SHA256:AA/BB", "SHA256:CC/DD"] }]);
    await render();

    await click(buttonByLabel("Forget host key SHA256:AA/BB for server.example:22"));

    expect(mockedInvoke).toHaveBeenCalledWith("ssh_trust_forget", {
      host: "server.example:22",
      fingerprint: "SHA256:AA/BB",
    });
    expect(container.textContent).not.toContain("SHA256:AA/BB");
    expect(container.textContent).toContain("SHA256:CC/DD");
  });

  it("dropping a host's last fingerprint removes the host", async () => {
    setup([{ host: "server.example:22", fingerprints: ["SHA256:AA/BB"] }]);
    await render();

    await click(buttonByLabel("Forget host key SHA256:AA/BB for server.example:22"));

    expect(container.querySelectorAll('[data-testid="ssh-trust-host"]')).toHaveLength(0);
    expect(query("ssh-trust-empty")).not.toBeNull();
  });

  it("forgets a whole host without a fingerprint argument", async () => {
    setup([{ host: "server.example:22", fingerprints: ["SHA256:AA/BB", "SHA256:CC/DD"] }]);
    await render();

    await click(buttonByLabel("Forget all remembered host keys for server.example:22"));

    expect(mockedInvoke).toHaveBeenCalledWith("ssh_trust_forget", {
      host: "server.example:22",
      fingerprint: null,
    });
    expect(container.querySelectorAll('[data-testid="ssh-trust-host"]')).toHaveLength(0);
  });

  it("hides itself when visibleFields excludes the SSH trust field", async () => {
    setup([{ host: "server.example:22", fingerprints: ["SHA256:AA/BB"] }]);
    await render({ visibleFields: new Set(["somethingElse"]) });
    expect(query("settings-ssh-trust")).toBeNull();
  });

  it("explains how ~/.ssh/known_hosts relates to this list (#6968, #8648)", async () => {
    setup([]);
    await render();
    const note = query("ssh-trust-known-hosts-note")?.textContent ?? "";
    expect(note).toContain("~/.ssh/known_hosts");
    expect(note).toContain("not listed here");
    // Forgetting here leaves the file alone; the prompt can replace a key in it (#8252).
    expect(note).toContain("changes only termiHub’s own list");
    expect(note).toContain("host-key prompt offers to replace it");
    expect(note).not.toContain("does not edit that file");
    expect(query("ssh-trust-empty")?.textContent).toContain("~/.ssh/known_hosts");
  });

  it("shows each key's type and the date it was trusted (#6968)", async () => {
    const addedAt = "2026-12-08T10:00:00Z";
    setup([
      {
        host: "server.example:22",
        fingerprints: ["SHA256:AA/BB", "SHA256:CC/DD"],
        keys: [
          { fingerprint: "SHA256:AA/BB", key_type: "ssh-ed25519", added_at: addedAt },
          { fingerprint: "SHA256:CC/DD", key_type: null, added_at: null },
        ],
      },
    ]);
    await render();
    const details = container.querySelectorAll('[data-testid="ssh-trust-key-detail"]');
    // A key remembered before details were recorded shows no detail line.
    expect(details).toHaveLength(1);
    expect(details[0].textContent).toBe(`ssh-ed25519 · trusted on ${formatCalendarDate(addedAt)}`);
  });

  it("renders a list from a backend without key details", async () => {
    setup([{ host: "server.example:22", fingerprints: ["SHA256:AA/BB"] }]);
    await render();
    expect(container.textContent).toContain("SHA256:AA/BB");
    expect(query("ssh-trust-key-detail")).toBeNull();
  });

  it("has no filter for a short list (#6968)", async () => {
    setup([{ host: "server.example:22", fingerprints: ["SHA256:AA/BB"] }]);
    await render();
    expect(query("ssh-trust-filter")).toBeNull();
  });

  it("filters a long list by host and key type (#6968)", async () => {
    const many: TrustList = Array.from({ length: SSH_TRUST_FILTER_THRESHOLD + 1 }, (_, i) => ({
      host: `host${i}.example:22`,
      fingerprints: [`SHA256:K${i}`],
      keys: [
        {
          fingerprint: `SHA256:K${i}`,
          key_type: i === 3 ? "ssh-rsa" : "ssh-ed25519",
          added_at: null,
        },
      ],
    }));
    setup(many);
    await render();
    const input = container.querySelector<HTMLInputElement>('[data-testid="ssh-trust-filter"]');
    expect(input).not.toBeNull();
    expect(container.querySelectorAll('[data-testid="ssh-trust-host"]')).toHaveLength(many.length);

    await type(input!, "host5");
    expect(container.querySelectorAll('[data-testid="ssh-trust-host"]')).toHaveLength(1);
    expect(container.textContent).toContain("host5.example:22");

    await type(input!, "ssh-rsa");
    expect(container.querySelectorAll('[data-testid="ssh-trust-host"]')).toHaveLength(1);
    expect(container.textContent).toContain("host3.example:22");

    await type(input!, "nowhere");
    expect(container.querySelectorAll('[data-testid="ssh-trust-host"]')).toHaveLength(0);
    expect(query("ssh-trust-no-match")).not.toBeNull();
  });
});

/** Set a controlled input's value the way a user typing would. */
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
