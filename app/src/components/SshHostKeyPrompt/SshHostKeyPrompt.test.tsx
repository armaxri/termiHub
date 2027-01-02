/**
 * Tests for {@link SshHostKeyPrompt} — the global interactive SSH host-key
 * trust dialog (#1959). Verifies the three verdicts route the right
 * (accept, remember) pair through `sshHostKeyDecision`, that a changed key shows
 * the MITM warning, and that concurrent prompts are shown one at a time.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import type { SshHostKeyPromptPayload } from "@/types/sshHostKey";

// Capture the event callback the component registers so tests can fire prompts.
let emitPrompt: ((p: SshHostKeyPromptPayload) => void) | undefined;
let emitClosed: ((p: { prompt_id: string }) => void) | undefined;
const decisionMock = vi.fn().mockResolvedValue(true);
const previewMock = vi.fn();
const replaceMock = vi.fn();

vi.mock("@/services/events", () => ({
  onSshHostKeyPrompt: (cb: (p: SshHostKeyPromptPayload) => void) => {
    emitPrompt = cb;
    return Promise.resolve(() => {});
  },
  onSshHostKeyPromptClosed: (cb: (p: { prompt_id: string }) => void) => {
    emitClosed = cb;
    return Promise.resolve(() => {});
  },
}));

vi.mock("@/services/api", () => ({
  sshHostKeyDecision: (promptId: string, accept: boolean, remember: boolean) =>
    decisionMock(promptId, accept, remember),
  sshKnownHostsReplacePreview: (host: string, port: number) => previewMock(host, port),
  sshKnownHostsReplace: (promptId: string, fps: string[]) => replaceMock(promptId, fps),
}));

import { SshHostKeyPrompt } from "./SshHostKeyPrompt";
import { fingerprintGlyphSignature } from "@/components/ui/FingerprintGlyph";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";

let container: HTMLDivElement;
let root: Root;

function render(ui: React.ReactElement) {
  act(() => root.render(ui));
}

async function fire(payload: SshHostKeyPromptPayload) {
  // Flush the mocked listener registration, then deliver the event.
  await act(async () => {
    await Promise.resolve();
  });
  act(() => emitPrompt?.(payload));
}

function click(testid: string) {
  act(() => {
    (document.querySelector(`[data-testid="${testid}"]`) as HTMLElement).click();
  });
}

const unknownPrompt: SshHostKeyPromptPayload = {
  prompt_id: "p-1",
  host: "server.example",
  port: 2222,
  key_type: "ssh-ed25519",
  fingerprint: "SHA256:AABBCCDD",
  changed: false,
  previous_keys: null,
  owner: null,
};

const changedPrompt: SshHostKeyPromptPayload = {
  prompt_id: "p-2",
  host: "server.example",
  port: 2222,
  key_type: "ssh-ed25519",
  fingerprint: "SHA256:99887766",
  changed: true,
  previous_keys: null,
  owner: null,
};

// A changed key that carries the previously-trusted fingerprint for comparison.
const changedWithPriorPrompt: SshHostKeyPromptPayload = {
  prompt_id: "p-3",
  host: "server.example",
  port: 2222,
  key_type: "ssh-ed25519",
  fingerprint: "SHA256:99887766",
  changed: true,
  previous_keys: [{ key_type: "ssh-ed25519", fingerprint: "SHA256:AABBCCDD" }],
  owner: null,
};

describe("SshHostKeyPrompt", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    emitPrompt = undefined;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders nothing until a prompt arrives", () => {
    render(<SshHostKeyPrompt />);
    expect(document.querySelector('[data-testid="ssh-hostkey-prompt"]')).toBeNull();
  });

  it("shows the host:port, key type and fingerprint", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    expect(document.querySelector('[data-testid="ssh-hostkey-host"]')?.textContent).toBe(
      "server.example:2222"
    );
    expect(document.querySelector('[data-testid="ssh-hostkey-type"]')?.textContent).toBe(
      "ssh-ed25519"
    );
    expect(document.querySelector('[data-testid="ssh-hostkey-fingerprint"]')?.textContent).toBe(
      "SHA256:AABBCCDD"
    );
    // No MITM warning on first contact.
    expect(document.querySelector('[data-testid="ssh-hostkey-mitm-warning"]')).toBeNull();
  });

  it("routes reject as (false, false)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    click("ssh-hostkey-reject");
    expect(decisionMock).toHaveBeenCalledWith("p-1", false, false);
  });

  it("routes accept-once as (true, false)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    click("ssh-hostkey-accept-once");
    expect(decisionMock).toHaveBeenCalledWith("p-1", true, false);
  });

  it("routes accept-for-host as (true, true)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    click("ssh-hostkey-accept-remember");
    expect(decisionMock).toHaveBeenCalledWith("p-1", true, true);
  });

  it("copies the fingerprint to the clipboard from the copy button", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    // The copy action is async: settle its success state inside act.
    await act(async () => click("ssh-hostkey-fingerprint-copy"));
    expect(writeClipboard).toHaveBeenCalledWith("SHA256:AABBCCDD");
  });

  it("shows a MITM warning when the key changed", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedPrompt);
    const warning = document.querySelector('[data-testid="ssh-hostkey-mitm-warning"]');
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain("changed");
  });

  it("shows only the new fingerprint (no prior) on a changed key without a stored prior", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedPrompt);
    // No previously-trusted fingerprint to compare against.
    expect(document.querySelector('[data-testid="ssh-hostkey-prev-fingerprint"]')).toBeNull();
    // The single fingerprint keeps the "Fingerprint" label (not "New").
    const fp = document.querySelector('[data-testid="ssh-hostkey-fingerprint"]');
    expect(fp?.textContent).toContain("SHA256:99887766");
    expect(fp?.previousElementSibling?.textContent).toBe("Fingerprint");
  });

  it("names both trust sources when known_hosts contradicts a remembered key (#7755)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({
      ...changedWithPriorPrompt,
      prompt_id: "p-7755",
      previous_keys: [
        { key_type: null, fingerprint: "SHA256:99887766", source: "termihub" },
        { key_type: "ssh-ed25519", fingerprint: "SHA256:AABBCCDD", source: "knownHosts" },
      ],
    });
    const remembered = document.querySelector('[data-testid="ssh-hostkey-prev-fingerprint"]');
    const recorded = document.querySelector('[data-testid="ssh-hostkey-prev-fingerprint-1"]');
    expect(remembered?.previousElementSibling?.textContent).toBe("Remembered in termiHub");
    expect(recorded?.previousElementSibling?.textContent).toBe("In known_hosts");
    expect(document.querySelector('[data-testid="ssh-hostkey-changes"]')?.textContent).toContain(
      "termiHub remembers this key"
    );
  });

  it("renders previously-trusted and new fingerprints side-by-side when a prior is present", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedWithPriorPrompt);
    // Both fingerprints render, each labeled and copyable.
    const prev = document.querySelector('[data-testid="ssh-hostkey-prev-fingerprint"]');
    const next = document.querySelector('[data-testid="ssh-hostkey-fingerprint"]');
    expect(prev?.textContent).toContain("SHA256:AABBCCDD");
    expect(next?.textContent).toContain("SHA256:99887766");
    // Labels make the comparison explicit.
    expect(prev?.previousElementSibling?.textContent).toBe("Previously trusted");
    expect(next?.previousElementSibling?.textContent).toBe("Now presented");
    // Each fingerprint names its key type (#5627).
    expect(
      document.querySelector('[data-testid="ssh-hostkey-prev-fingerprint-type"]')?.textContent
    ).toBe("ssh-ed25519");
    expect(document.querySelector('[data-testid="ssh-hostkey-type"]')?.textContent).toBe(
      "ssh-ed25519"
    );
    expect(next?.contains(document.querySelector('[data-testid="ssh-hostkey-type"]'))).toBe(true);
    // Both have their own copy affordance.
    expect(
      document.querySelector('[data-testid="ssh-hostkey-prev-fingerprint-copy"]')
    ).not.toBeNull();
    expect(document.querySelector('[data-testid="ssh-hostkey-fingerprint-copy"]')).not.toBeNull();
  });

  it("lists the previously trusted key before the presented one (#5627)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedWithPriorPrompt);
    const prev = document.querySelector('[data-testid="ssh-hostkey-prev-fingerprint"]');
    const next = document.querySelector('[data-testid="ssh-hostkey-fingerprint"]');
    expect(prev && next && prev.compareDocumentPosition(next)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("shows a prior whose key type is unknown without a type line", async () => {
    render(<SshHostKeyPrompt />);
    await fire({
      ...changedWithPriorPrompt,
      previous_keys: [{ key_type: null, fingerprint: "SHA256:AABBCCDD" }],
    });
    expect(
      document.querySelector('[data-testid="ssh-hostkey-prev-fingerprint"]')?.textContent
    ).toBe("SHA256:AABBCCDD");
    expect(document.querySelector('[data-testid="ssh-hostkey-prev-fingerprint-type"]')).toBeNull();
  });

  it("offers to replace the trusted key on a changed key (#5627)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedWithPriorPrompt);
    expect(document.querySelector('[data-testid="ssh-hostkey-accept-remember"]')?.textContent).toBe(
      "Replace trusted key"
    );
    const body = document.querySelector('[data-testid="ssh-hostkey-prompt"]')?.textContent ?? "";
    expect(body).toContain("replaces the old key for server.example:2222");
    expect(body).not.toContain("remembers it so you are not asked again");
  });

  it("keeps the exact changed-key hint after sharing the replace defaults (#10125)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedWithPriorPrompt);
    expect(document.querySelector(".ui-trust-prompt__hint")?.textContent).toBe(
      "Verify the new fingerprint matches the one your server administrator reports. " +
        "\u201cReplace trusted key\u201d replaces the old key for server.example:2222, " +
        "so you are not asked again."
    );
  });

  it("danger-styles both accepts and defaults to Reject on a changed key (#5751)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedWithPriorPrompt);
    const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
    expect(byId("ssh-hostkey-accept-once")?.classList.contains("ui-btn--danger")).toBe(true);
    expect(byId("ssh-hostkey-accept-remember")?.classList.contains("ui-btn--danger")).toBe(true);
    expect(byId("ssh-hostkey-reject")?.classList.contains("ui-btn--primary")).toBe(true);
    expect(document.activeElement).toBe(byId("ssh-hostkey-reject"));
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
    });
    expect(decisionMock).toHaveBeenCalledTimes(1);
    expect(decisionMock).toHaveBeenCalledWith(changedWithPriorPrompt.prompt_id, false, false);
  });

  it("keeps the first-contact emphasis: Accept for host is primary", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`);
    expect(byId("ssh-hostkey-accept-remember")?.classList.contains("ui-btn--primary")).toBe(true);
    expect(byId("ssh-hostkey-accept-once")?.classList.contains("ui-btn--secondary")).toBe(true);
    // Reject is a normal secondary button and takes focus (#5826).
    expect(byId("ssh-hostkey-reject")?.classList.contains("ui-btn--secondary")).toBe(true);
    expect(document.activeElement).toBe(byId("ssh-hostkey-reject"));
  });

  it("puts Reject right of both accepts on a changed key (#5826)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedWithPriorPrompt);
    const order = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid^="ssh-hostkey-"][class*="ui-btn--"]')
    )
      .map((b) => b.dataset.testid)
      .filter((id) => !id?.endsWith("-copy"));
    expect(order).toEqual([
      "ssh-hostkey-accept-once",
      "ssh-hostkey-accept-remember",
      "ssh-hostkey-reject",
    ]);
  });

  it("keeps Accept for host on first contact", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    expect(document.querySelector('[data-testid="ssh-hostkey-accept-remember"]')?.textContent).toBe(
      "Accept for host"
    );
  });

  it("copies the previously-trusted fingerprint from its copy button", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedWithPriorPrompt);
    // The copy action is async: settle its success state inside act.
    await act(async () => click("ssh-hostkey-prev-fingerprint-copy"));
    expect(writeClipboard).toHaveBeenCalledWith("SHA256:AABBCCDD");
  });

  it("serialises concurrent prompts one at a time", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    act(() => emitPrompt?.(changedPrompt));
    // The first prompt is shown; the second is queued behind it.
    expect(document.querySelector('[data-testid="ssh-hostkey-fingerprint"]')?.textContent).toBe(
      "SHA256:AABBCCDD"
    );
    click("ssh-hostkey-accept-once");
    expect(decisionMock).toHaveBeenCalledWith("p-1", true, false);
    // After deciding the first, the queued changed-key prompt surfaces.
    expect(document.querySelector('[data-testid="ssh-hostkey-fingerprint"]')?.textContent).toBe(
      "SHA256:99887766"
    );
    expect(document.querySelector('[data-testid="ssh-hostkey-mitm-warning"]')).not.toBeNull();
  });
});

describe("SshHostKeyPrompt — stale prompts (#5185)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    decisionMock.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const modal = () => document.querySelector('[data-testid="ssh-hostkey-prompt"]');

  it("closes the open prompt when its connect is aborted or times out", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    expect(modal()).not.toBeNull();

    act(() => emitClosed?.({ prompt_id: unknownPrompt.prompt_id }));

    expect(modal()).toBeNull();
    // Closing a withdrawn prompt is not a verdict: nothing is sent back.
    expect(decisionMock).not.toHaveBeenCalled();
  });

  it("drops a queued prompt whose connect gave up, keeping the open one", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    act(() => emitPrompt?.({ ...unknownPrompt, prompt_id: "p-2", host: "second.example" }));

    act(() => emitClosed?.({ prompt_id: "p-2" }));
    expect(document.querySelector('[data-testid="ssh-hostkey-host"]')?.textContent).toBe(
      "server.example:2222"
    );

    click("ssh-hostkey-reject");
    expect(modal()).toBeNull();
    expect(decisionMock).toHaveBeenCalledTimes(1);
    expect(decisionMock).toHaveBeenCalledWith("p-1", false, false);
  });

  it("ignores a close for a prompt it never showed", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    act(() => emitClosed?.({ prompt_id: "unknown" }));
    expect(modal()).not.toBeNull();
  });
});

describe("SshHostKeyPrompt — connection name and comparison aid (#5862)", () => {
  const q = (testid: string) => document.querySelector(`[data-testid="${testid}"]`);
  let tabId = "";

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    tabId = useAppStore.getState().addTab("prod web", "ssh", {
      type: "ssh",
      config: { host: "server.example", port: 2222, username: "me", authMethod: "agent" },
    } as Parameters<ReturnType<typeof useAppStore.getState>["addTab"]>[2]);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    const panel = collectLiveTabs(useAppStore.getState()).find((t) => t.id === tabId)?.panelId;
    if (panel) useAppStore.getState().closeTab(tabId, panel);
    vi.clearAllMocks();
  });

  it("names the connection of the tab that raised a first-contact prompt", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...unknownPrompt, owner: `${tabId}:0` });
    expect(q("ssh-hostkey-connection")?.textContent).toBe("prod web");
    // Listed first, before the host it connects to.
    expect(q("ssh-hostkey-connection")!.compareDocumentPosition(q("ssh-hostkey-host")!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("names the connection on a changed-key prompt too", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...changedWithPriorPrompt, owner: `${tabId}:1` });
    expect(q("ssh-hostkey-connection")?.textContent).toBe("prod web");
  });

  it("shows no connection line for a prompt without an owning tab", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    expect(q("ssh-hostkey-connection")).toBeNull();
    expect(q("ssh-hostkey-host")).not.toBeNull();
  });

  it("names the connection the backend gave a prompt with no owning tab (#5943)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...unknownPrompt, connection_name: "web-db (tunnel)" });
    expect(q("ssh-hostkey-connection")?.textContent).toBe("web-db (tunnel)");
    expect(q("ssh-hostkey-connection")!.compareDocumentPosition(q("ssh-hostkey-host")!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("names the backend's connection on a changed-key prompt too (#5943)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...changedWithPriorPrompt, connection_name: "build box (agent)" });
    expect(q("ssh-hostkey-connection")?.textContent).toBe("build box (agent)");
  });

  it("prefers the owning tab's title over the backend's name (#5943)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...unknownPrompt, owner: `${tabId}:0`, connection_name: "saved name" });
    expect(q("ssh-hostkey-connection")?.textContent).toBe("prod web");
  });

  it("falls back to the backend's name when the owner is not a live tab (#5943)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...unknownPrompt, owner: "test:abc", connection_name: "draft web" });
    expect(q("ssh-hostkey-connection")?.textContent).toBe("draft web");
  });

  it("says a jump-host prompt is for a hop, between connection and host (#6968)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({
      ...unknownPrompt,
      host: "bastion.example.com",
      connection_name: "prod",
      role: { kind: "jumpHost", index: 1, count: 2 },
    });
    expect(q("ssh-hostkey-role")?.textContent).toBe("Jump host 1 of 2");
    expect(q("ssh-hostkey-connection")!.compareDocumentPosition(q("ssh-hostkey-role")!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(q("ssh-hostkey-role")!.compareDocumentPosition(q("ssh-hostkey-host")!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("says how many hops the target sits behind (#6968)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...changedWithPriorPrompt, role: { kind: "target", hops: 2 } });
    expect(q("ssh-hostkey-role")?.textContent).toBe("2 jump hosts");
  });

  it("shows no Via line for a direct connect (#6968)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    expect(q("ssh-hostkey-role")).toBeNull();
  });

  it("shows no connection line for a blank backend name (#5943)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...unknownPrompt, connection_name: "   " });
    expect(q("ssh-hostkey-connection")).toBeNull();
  });

  it("draws distinct glyphs, says what changed and offers to copy the new fingerprint", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedWithPriorPrompt);
    const prev = q("ssh-hostkey-prev-fingerprint-glyph")?.getAttribute("data-glyph");
    const next = q("ssh-hostkey-fingerprint-glyph")?.getAttribute("data-glyph");
    expect(prev).toBeTruthy();
    expect(next).toBeTruthy();
    expect(prev).not.toBe(next);
    expect(q("ssh-hostkey-changes")?.textContent).toContain("The fingerprint is different");
    expect(q("ssh-hostkey-changes")?.textContent).toContain("key type is the same (ssh-ed25519)");
    expect(q("ssh-hostkey-fingerprint-copy")?.getAttribute("aria-label")).toBe(
      "Copy new fingerprint"
    );
  });

  it("renders both real-length fingerprints in full on a changed key (#6699)", async () => {
    const prior = "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8";
    const next = "SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU";
    render(<SshHostKeyPrompt />);
    await fire({
      ...changedWithPriorPrompt,
      fingerprint: next,
      previous_keys: [{ key_type: "ssh-ed25519", fingerprint: prior }],
    });
    const text = (id: string) => q(id)?.querySelector(".ui-trust-prompt__fingerprint")?.textContent;
    expect(text("ssh-hostkey-prev-fingerprint")).toBe(prior);
    expect(text("ssh-hostkey-fingerprint")).toBe(next);
  });

  it("says keys of a different type are known, naming both, and keeps the warning (#7768)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({
      ...changedPrompt,
      key_type: "ssh-ed25519",
      previous_keys: [{ key_type: "ssh-rsa", fingerprint: "SHA256:AABBCCDD" }],
      other_key_type: true,
    });
    const dialog = q("ssh-hostkey-prompt")?.textContent ?? "";
    expect(dialog).toContain("Keys of a different type are already known for this host");
    expect(dialog).not.toContain("a different host key than the one you trusted");
    const changes = q("ssh-hostkey-changes")?.textContent ?? "";
    // The old key's type shows once, in its fingerprint label, not again in
    // the changes list (#7860).
    expect(changes).toBe("The server now presents ssh-ed25519.");
    expect(changes).not.toContain("Recorded");
    expect(q("ssh-hostkey-prev-fingerprint-type")?.textContent).toBe("ssh-rsa");
    expect(dialog.split("ssh-rsa").length - 1).toBe(1);
    expect(changes).not.toContain("The fingerprint is different");
    // The lead says it; the changes list does not repeat it (#7819).
    expect(dialog.split("Keys of a different type are already known").length - 1).toBe(1);
    expect(changes).not.toContain("Keys of a different type");
    expect(q("ssh-hostkey-mitm-warning")).not.toBeNull();
    // known_hosts holds the other-type record: replacing it there asks first.
    expect(q("ssh-hostkey-accept-remember")?.textContent).toBe("Replace trusted key…");
  });

  describe("an old key recorded in ~/.ssh/known_hosts (#7819, #8252)", () => {
    const withSource = (source: "termihub" | "knownHosts" | "both", port = 2222) => ({
      ...changedWithPriorPrompt,
      port,
      previous_keys: [{ key_type: "ssh-ed25519", fingerprint: "SHA256:AABBCCDD", source }],
    });

    it("keeps the replace copy when only termiHub remembers the old key", async () => {
      render(<SshHostKeyPrompt />);
      await fire(withSource("termihub"));
      expect(q("ssh-hostkey-accept-remember")?.textContent).toBe("Replace trusted key");
      const dialog = q("ssh-hostkey-prompt")?.textContent ?? "";
      expect(dialog).toContain("so you are not asked again");
      expect(q("ssh-hostkey-accept-remember")?.textContent).not.toContain("…");
    });

    it.each(["knownHosts", "both"] as const)(
      "offers to replace the key in known_hosts after a confirm (source %s)",
      async (source) => {
        render(<SshHostKeyPrompt />);
        await fire(withSource(source));
        expect(q("ssh-hostkey-accept-remember")?.textContent).toBe("Replace trusted key…");
        const dialog = q("ssh-hostkey-prompt")?.textContent ?? "";
        // No promise the file cannot keep: it says what happens to known_hosts.
        expect(dialog).not.toContain("so you are not asked again");
        expect(dialog).toContain("The old key is in your ~/.ssh/known_hosts");
        expect(dialog).toContain("asks before writing it");
        expect(q("ssh-hostkey-known-hosts-note")).toBeNull();
      }
    );

    it("describes the replace button with the known_hosts hint", async () => {
      render(<SshHostKeyPrompt />);
      await fire(withSource("knownHosts"));
      const btn = q("ssh-hostkey-accept-remember");
      const ids = (btn?.getAttribute("aria-describedby") ?? "").split(" ");
      const text = ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
      expect(text).toContain("shows what changes in that file");
    });

    it("does not decide when the replace button is chosen: it opens the confirm", async () => {
      previewMock.mockResolvedValue({
        file: "/f",
        keys: [],
        wildcard_lines: [],
        revoked_lines: [],
        error: null,
      });
      render(<SshHostKeyPrompt />);
      await fire(withSource("knownHosts"));
      await act(async () => click("ssh-hostkey-accept-remember"));
      expect(decisionMock).not.toHaveBeenCalled();
      expect(q("ssh-known-hosts-replace")).not.toBeNull();
    });

    describe("replacing the old key in known_hosts (#8252)", () => {
      const FILE = "/home/ana/.ssh/known_hosts";
      const preview = {
        file: FILE,
        keys: [{ key_type: "ssh-ed25519", fingerprint: "SHA256:AABBCCDD" }],
        wildcard_lines: [] as number[],
        revoked_lines: [] as number[],
        error: null as string | null,
      };

      async function openConfirm(port = 2222) {
        render(<SshHostKeyPrompt />);
        await fire(withSource("knownHosts", port));
        await act(async () => click("ssh-hostkey-accept-remember"));
        await act(async () => {
          await Promise.resolve();
        });
      }

      it("confirms first, naming host and port, the old and new key and the file", async () => {
        previewMock.mockResolvedValue(preview);
        await openConfirm();
        expect(previewMock).toHaveBeenCalledWith("server.example", 2222);
        expect(replaceMock).not.toHaveBeenCalled();
        expect(q("ssh-known-hosts-replace-host")?.textContent).toBe("[server.example]:2222");
        expect(q("ssh-known-hosts-replace-old")?.textContent).toBe("SHA256:AABBCCDD");
        expect(q("ssh-known-hosts-replace-new")?.textContent).toBe("SHA256:99887766");
        expect(q("ssh-known-hosts-replace-file")?.textContent).toBe(FILE);
        expect(q("ssh-known-hosts-replace-backup")?.textContent).toContain(`${FILE}.old`);
        const confirm = q("ssh-known-hosts-replace-confirm") as HTMLButtonElement;
        expect(confirm.textContent).toBe("Replace key in known_hosts");
        expect(confirm.disabled).toBe(false);
        // No fallback command while nothing went wrong.
        expect(q("ssh-known-hosts-replace-command")).toBeNull();
        // Nothing decided yet: the prompt is still waiting.
        expect(decisionMock).not.toHaveBeenCalled();
      });

      it("draws each key with the same glyph and copy as the prompt (#9320)", async () => {
        previewMock.mockResolvedValue(preview);
        await openConfirm();
        const dialog = q("ssh-known-hosts-replace")!;
        const oldGlyph = q("ssh-known-hosts-replace-old-glyph");
        const newGlyph = q("ssh-known-hosts-replace-new-glyph");
        expect(dialog.contains(oldGlyph)).toBe(true);
        expect(dialog.contains(newGlyph)).toBe(true);
        expect(oldGlyph?.getAttribute("data-glyph")).toBe(
          fingerprintGlyphSignature("SHA256:AABBCCDD")
        );
        // The new key looks exactly as the prompt drew it one step before.
        expect(newGlyph?.getAttribute("data-glyph")).toBe(
          q("ssh-hostkey-fingerprint-glyph")?.getAttribute("data-glyph")
        );
        expect(q("ssh-known-hosts-replace-old-copy")?.getAttribute("aria-label")).toBe(
          "Copy old fingerprint"
        );
        await act(async () => click("ssh-known-hosts-replace-new-copy"));
        expect(writeClipboard).toHaveBeenCalledWith("SHA256:99887766");
      });

      it("replaces the confirmed keys for this prompt, then trusts the new key", async () => {
        previewMock.mockResolvedValue(preview);
        replaceMock.mockResolvedValue({
          outcome: "replaced",
          file: FILE,
          backup: `${FILE}.old`,
          replaced: preview.keys,
        });
        await openConfirm();
        await act(async () => click("ssh-known-hosts-replace-confirm"));
        expect(replaceMock).toHaveBeenCalledWith("p-3", ["SHA256:AABBCCDD"]);
        expect(decisionMock).toHaveBeenCalledWith("p-3", true, true);
      });

      it("cancel changes nothing and keeps the prompt open", async () => {
        previewMock.mockResolvedValue(preview);
        await openConfirm();
        click("ssh-known-hosts-replace-cancel");
        expect(replaceMock).not.toHaveBeenCalled();
        expect(decisionMock).not.toHaveBeenCalled();
        expect(q("ssh-known-hosts-replace")).toBeNull();
        expect(q("ssh-hostkey-prompt")).not.toBeNull();
      });

      it("says honestly when the file cannot be written and offers the command", async () => {
        previewMock.mockResolvedValue(preview);
        replaceMock.mockResolvedValue({
          outcome: "failed",
          file: FILE,
          reason: `termiHub could not write ${FILE}: Permission denied. The file was not changed.`,
        });
        await openConfirm();
        await act(async () => click("ssh-known-hosts-replace-confirm"));
        const error = q("ssh-known-hosts-replace-error")?.textContent ?? "";
        expect(error).toContain("Permission denied");
        expect(error).toContain("The file was not changed");
        expect(error).toContain("run this command");
        expect(q("ssh-known-hosts-replace-command")?.textContent).toBe(
          "ssh-keygen -R '[server.example]:2222'"
        );
        expect(decisionMock).not.toHaveBeenCalled();
        expect(q("ssh-known-hosts-replace")).not.toBeNull();
      });

      it("names the bare host in the fallback command for the default port", async () => {
        previewMock.mockResolvedValue(preview);
        replaceMock.mockRejectedValue(new Error("boom"));
        await openConfirm(22);
        await act(async () => click("ssh-known-hosts-replace-confirm"));
        expect(q("ssh-known-hosts-replace-error")?.textContent).toContain("boom");
        expect(q("ssh-known-hosts-replace-command")?.textContent).toBe(
          "ssh-keygen -R server.example"
        );
        await act(async () => click("ssh-known-hosts-replace-command-copy"));
        expect(writeClipboard).toHaveBeenCalledWith("ssh-keygen -R server.example");
      });

      it("reports when the entry vanished before the write and decides nothing", async () => {
        previewMock.mockResolvedValue(preview);
        replaceMock.mockResolvedValue({ outcome: "nothingReplaced", file: FILE });
        await openConfirm();
        await act(async () => click("ssh-known-hosts-replace-confirm"));
        expect(q("ssh-known-hosts-replace-error")?.textContent).toContain(
          "no entry termiHub can replace"
        );
        expect(decisionMock).not.toHaveBeenCalled();
      });

      it("refuses a host with an @revoked line and explains why", async () => {
        previewMock.mockResolvedValue({ ...preview, revoked_lines: [4] });
        await openConfirm();
        const revoked = q("ssh-known-hosts-replace-revoked")?.textContent ?? "";
        expect(revoked).toContain("Line 4");
        expect(revoked).toContain("revoked");
        expect(revoked).toContain("never changes a revoked entry");
        expect((q("ssh-known-hosts-replace-confirm") as HTMLButtonElement).disabled).toBe(true);
        expect(q("ssh-known-hosts-replace-backup")).toBeNull();
      });

      it("cannot confirm when the file has no entry it can replace", async () => {
        previewMock.mockResolvedValue({ ...preview, keys: [], wildcard_lines: [3] });
        await openConfirm();
        expect((q("ssh-known-hosts-replace-confirm") as HTMLButtonElement).disabled).toBe(true);
        expect(q("ssh-known-hosts-replace-nothing")?.textContent).toContain(FILE);
        expect(q("ssh-known-hosts-replace-wildcard")?.textContent).toContain("Line 3");
      });

      it("shows a read failure with the command and cannot confirm", async () => {
        previewMock.mockResolvedValue({
          ...preview,
          keys: [],
          error: `termiHub could not read ${FILE}: Permission denied`,
        });
        await openConfirm();
        expect(q("ssh-known-hosts-replace-error")?.textContent).toContain("could not read");
        expect(q("ssh-known-hosts-replace-command")).not.toBeNull();
        expect((q("ssh-known-hosts-replace-confirm") as HTMLButtonElement).disabled).toBe(true);
      });
    });
  });

  it("keeps the changed-key copy for a same-type key change (#7768)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(changedWithPriorPrompt);
    const dialog = q("ssh-hostkey-prompt")?.textContent ?? "";
    expect(dialog).toContain("a different host key than the one you trusted");
    expect(dialog).not.toContain("Keys of a different type");
  });

  it("says known_hosts trusts a CA for the host and termiHub does not check certificates (#7769)", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...unknownPrompt, cert_authority: true });
    const notice = q("ssh-hostkey-cert-authority")?.textContent ?? "";
    expect(notice).toContain("certificate authority");
    expect(notice).toContain("SSH host certificates");
    expect(notice).toContain("does not check host certificates yet");
    expect(notice).toContain("Compare the fingerprint");
    // Still a first-contact prompt: no MITM warning.
    expect(q("ssh-hostkey-mitm-warning")).toBeNull();
    expect(q("ssh-hostkey-fingerprint")).not.toBeNull();
  });

  it("shows no CA notice for a plain first contact (#7769)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    expect(q("ssh-hostkey-cert-authority")).toBeNull();
  });

  it("shows the glyph but no change list on first contact (#6699)", async () => {
    render(<SshHostKeyPrompt />);
    await fire(unknownPrompt);
    expect(q("ssh-hostkey-fingerprint-glyph")?.getAttribute("data-glyph")).toBeTruthy();
    expect(q("ssh-hostkey-changes")).toBeNull();
    expect(q("ssh-hostkey-fingerprint-copy")?.getAttribute("aria-label")).toBe("Copy fingerprint");
  });
});

describe("SshHostKeyPrompt — pauses its own connect's deadline (#5243)", () => {
  const TAB = "tab-hk";
  const deadline = () => useAppStore.getState().terminalConnectDeadline[TAB];

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      terminalConnectDeadline: { [TAB]: { kind: "connecting", at: Date.now() + 90_000 } },
      terminalRetryCounters: {},
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState({ terminalConnectDeadline: {} });
  });

  it("pauses the owning tab's deadline while open and resumes it on a decision", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...unknownPrompt, owner: `${TAB}:0` });
    expect(deadline()?.pausedBy).toEqual([unknownPrompt.prompt_id]);

    click("ssh-hostkey-accept-once");
    expect(deadline()?.pausedAt).toBeUndefined();
    expect(deadline()?.pausedBy).toBeUndefined();
  });

  it("resumes the deadline when the prompt is withdrawn", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...unknownPrompt, owner: `${TAB}:0` });
    act(() => emitClosed?.({ prompt_id: unknownPrompt.prompt_id }));
    expect(deadline()?.pausedAt).toBeUndefined();
  });

  it("leaves the deadline alone for another connect's prompt", async () => {
    render(<SshHostKeyPrompt />);
    await fire({ ...unknownPrompt, owner: "tab-other:0" });
    expect(deadline()?.pausedAt).toBeUndefined();
  });

  describe("How do I check? (#8844)", () => {
    const command = () =>
      document.querySelector('[data-testid="ssh-hostkey-check-command"]')?.textContent;

    it("draws the neutral unverified shield on first contact", async () => {
      render(<SshHostKeyPrompt />);
      await fire(unknownPrompt);
      const title = document.querySelector(".ui-trust-prompt__title");
      expect(title?.querySelector(".lucide-shield-question-mark")).not.toBeNull();
      expect(title?.querySelector(".lucide-shield-check")).toBeNull();
    });

    it("offers a closed disclosure with the ssh-keygen -lf command for the key type", async () => {
      render(<SshHostKeyPrompt />);
      await fire(unknownPrompt);
      const details = document.querySelector<HTMLDetailsElement>(
        '[data-testid="ssh-hostkey-check"]'
      );
      expect(details?.tagName).toBe("DETAILS");
      expect(details?.open).toBe(false);
      expect(document.querySelector('[data-testid="ssh-hostkey-check-summary"]')?.textContent).toBe(
        "How do I check?"
      );
      expect(command()).toBe("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub");
      expect(details?.textContent).toContain("On the server, run:");
      expect(details?.textContent).toContain("must match the fingerprint above exactly");
    });

    it.each([
      ["rsa-sha2-512", "ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub"],
      ["ecdsa-sha2-nistp256", "ssh-keygen -lf /etc/ssh/ssh_host_ecdsa_key.pub"],
    ])("matches the file to a %s key", async (keyType, expected) => {
      render(<SshHostKeyPrompt />);
      await fire({ ...unknownPrompt, key_type: keyType });
      expect(command()).toBe(expected);
    });

    it("shows the command for the new key on a changed key too", async () => {
      render(<SshHostKeyPrompt />);
      await fire({
        ...changedWithPriorPrompt,
        key_type: "ssh-rsa",
        previous_keys: [{ key_type: "ssh-ed25519", fingerprint: "SHA256:AABBCCDD" }],
      });
      expect(command()).toBe("ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub");
    });

    it("copies the command to the clipboard", async () => {
      render(<SshHostKeyPrompt />);
      await fire(unknownPrompt);
      click("ssh-hostkey-check-command-copy");
      expect(writeClipboard).toHaveBeenCalledWith(
        "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub"
      );
    });
  });
});
