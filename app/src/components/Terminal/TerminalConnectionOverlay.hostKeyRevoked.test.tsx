/**
 * A host key revoked in known_hosts on the terminal connection overlay (#7818).
 *
 * A key marked `@revoked` is refused without a prompt (#7754). It used to read
 * as "You rejected the host key" with a **Review key** that only reconnected
 * into the same refusal. This pins the honest screen: its own heading and
 * hint, neither Review key nor Retry, and (#7859) the refused key's type and
 * fingerprint with a copy button that leads, Edit connection only secondary.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

import { TerminalConnectionOverlay } from "./TerminalConnectionOverlay";
import { fingerprintGlyphSignature } from "@/components/ui/FingerprintGlyph";
import { useAppStore } from "@/store/appStore";
import { connectionErrorKindFromCode } from "@/utils/connectionErrorHints";

const TAB_ID = "tab-hkr";
const PANEL_ID = "panel-hkr";
const KEY = {
  keyType: "ssh-ed25519",
  fingerprint: "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
};
const REVOKED =
  "The host key of db.internal:22 is marked as revoked in known_hosts, so the connection was " +
  `refused. Refused key: ${KEY.keyType} ${KEY.fingerprint}`;

let container: HTMLDivElement;
let root: Root;
const openConnectionEditorTab = vi.fn();
const retryTerminalSpawn = vi.fn();

function renderRevoked(
  props: { connectionId?: string } = { connectionId: "conn-1" },
  refusedKey: typeof KEY | null = KEY
) {
  useAppStore.setState({
    terminalSpawnErrors: { [TAB_ID]: REVOKED },
    // The kind the tab derives from the backend's `host_key_revoked` code.
    terminalSpawnErrorKinds: { [TAB_ID]: connectionErrorKindFromCode("host_key_revoked") },
    terminalRefusedHostKeys: refusedKey ? { [TAB_ID]: refusedKey } : {},
  });
  act(() => {
    root.render(
      <TerminalConnectionOverlay
        tabId={TAB_ID}
        panelId={PANEL_ID}
        tabTitle="prod-db"
        isVisible={true}
        sessionType="ssh"
        target="db.internal"
        {...props}
      />
    );
  });
}

const query = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const heading = () => document.querySelector(".ui-content-overlay__heading")?.textContent ?? "";

describe("TerminalConnectionOverlay — revoked host key (#7818)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useAppStore.setState({
      terminalSpawnErrors: {},
      terminalSpawnErrorKinds: {},
      terminalRefusedHostKeys: {},
      terminalAutoRetryCount: {},
      terminalWaitingForAgent: {},
      terminalRetryCounters: {},
      terminalReattaching: {},
      openConnectionEditorTab,
      retryTerminalSpawn,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("says the key is revoked, not that the user rejected it", () => {
    renderRevoked();
    expect(heading()).toBe("This server's host key has been revoked");
    expect(container.textContent).not.toMatch(/You rejected/);
    expect(container.textContent).toMatch(/known_hosts marks this key as revoked/);
    expect(container.textContent).not.toMatch(/review the key again/i);
  });

  it("keeps the backend's sentence behind Details", () => {
    renderRevoked();
    expect(document.querySelector(".ui-connect-progress__error")).toBeNull();
    expect(query("terminal-connection-error-details")?.textContent).toContain(REVOKED);
  });

  it("offers Edit connection only as a secondary action, and no Review key or Retry", () => {
    renderRevoked();
    expect(query("terminal-connection-review-key-btn")).toBeNull();
    expect(query("terminal-connection-retry-btn")).toBeNull();
    const edit = query("terminal-connection-edit-btn");
    expect(edit?.textContent).toBe("Edit connection");
    expect(edit?.className).not.toMatch(/primary/);
    expect(edit?.className).toMatch(/secondary/);
    expect(query("terminal-connection-cancel-btn")).not.toBeNull();
  });

  it("shows the refused key's type and fingerprint (#7859)", () => {
    renderRevoked();
    expect(query("terminal-connection-refused-key-type")?.textContent).toBe("ssh-ed25519");
    expect(query("terminal-connection-refused-key-fingerprint")?.textContent).toBe(KEY.fingerprint);
  });

  it("draws the refused key with the host-key prompt's glyph (#9320)", () => {
    renderRevoked();
    const facts = query("terminal-connection-refused-key")!;
    const glyph = query("terminal-connection-refused-key-glyph");
    expect(facts.contains(glyph)).toBe(true);
    expect(glyph?.getAttribute("data-glyph")).toBe(fingerprintGlyphSignature(KEY.fingerprint));
  });

  it("copies the refused key's fingerprint, the action that takes focus (#7859)", async () => {
    renderRevoked();
    const copy = query("terminal-connection-refused-key-copy");
    expect(copy?.getAttribute("aria-label")).toBe("Copy fingerprint");
    expect(document.activeElement).toBe(copy);
    await act(async () => copy!.click());
    expect(writeText).toHaveBeenCalledWith(KEY.fingerprint);
  });

  it("does not tell the user to remove the revoked entry (#7859)", () => {
    renderRevoked();
    expect(container.textContent).not.toMatch(/remove/i);
  });

  it("shows no key facts when the refusal named no key (an older agent)", () => {
    renderRevoked(undefined, null);
    expect(query("terminal-connection-refused-key")).toBeNull();
    expect(heading()).toBe("This server's host key has been revoked");
  });

  it("Edit connection opens the saved connection's editor on the host", () => {
    renderRevoked();
    act(() => query("terminal-connection-edit-btn")!.click());
    expect(openConnectionEditorTab).toHaveBeenCalledWith(
      "conn-1",
      undefined,
      expect.objectContaining({ field: "host" })
    );
    expect(retryTerminalSpawn).not.toHaveBeenCalled();
  });

  it("leaves a user's own rejection on its Review key screen", () => {
    useAppStore.setState({
      terminalSpawnErrors: { [TAB_ID]: "You rejected the host key of db.internal:22" },
      terminalSpawnErrorKinds: { [TAB_ID]: connectionErrorKindFromCode("host_key_untrusted") },
    });
    act(() => {
      root.render(
        <TerminalConnectionOverlay
          tabId={TAB_ID}
          panelId={PANEL_ID}
          tabTitle="prod-db"
          isVisible={true}
          sessionType="ssh"
          connectionId="conn-1"
        />
      );
    });
    expect(heading()).toBe("You rejected the host key");
    expect(query("terminal-connection-review-key-btn")?.textContent).toBe("Review key");
  });
});
