import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  COMPACT_EMPTY_TEXT,
  connectionsPurpose,
  ConnectionsEmptyState,
} from "./ConnectionsEmptyState";
import { useAppStore } from "@/store/appStore";
import type { ConnectionTypeInfo } from "@/types/generated/ConnectionTypeInfo";

/** The registry as a full desktop build sends it, in registry order. */
const REGISTRY = [
  ["local", "Local shell"],
  ["serial", "Serial port"],
  ["ssh", "SSH"],
  ["telnet", "Telnet"],
  ["docker", "Docker"],
  ["wsl", "WSL"],
  ["ftp", "FTP"],
  ["vnc", "VNC"],
  ["rdp", "RDP"],
].map(([typeId, displayName]) => ({ typeId, displayName }) as ConnectionTypeInfo);

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(onNewConnection = vi.fn()) {
  act(() => {
    root.render(<ConnectionsEmptyState onNewConnection={onNewConnection} />);
  });
  return onNewConnection;
}

describe("ConnectionsEmptyState", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders the zero-state title and a New Connection call-to-action", () => {
    render();
    expect(query("connections-empty-state")).not.toBeNull();
    expect(container.textContent).toContain("No connections yet");
    expect(query("connections-empty-new-connection")).not.toBeNull();
  });

  it("invokes onNewConnection when the New Connection button is clicked", () => {
    const onNewConnection = render();
    act(() => query("connections-empty-new-connection")?.click());
    expect(onNewConnection).toHaveBeenCalledTimes(1);
  });

  // #5954: the card is about connections only. The workflows note lives in the
  // Workflows view, so nothing here reads as if connections need a switch.
  it("never mentions experimental features or workflows", () => {
    render();
    const card = query("connections-empty-state")!;
    expect(card.textContent).not.toMatch(/experimental|workflow|turn on/i);
    expect(query("connections-empty-experimental-hint")).toBeNull();
    // The only button is the call-to-action.
    const buttons = card.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute("data-testid")).toBe("connections-empty-new-connection");
  });

  it("keeps the compact line free of the experimental note", () => {
    act(() => {
      root.render(<ConnectionsEmptyState onNewConnection={vi.fn()} compact />);
    });
    expect(query("connections-empty-state")!.textContent).not.toMatch(/experimental|workflow/i);
  });

  it("has no stray punctuation-only text node (#5621)", () => {
    render();
    const walker = document.createTreeWalker(
      query("connections-empty-state")!,
      NodeFilter.SHOW_TEXT
    );
    const orphans: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? "";
      if (text !== "" && /^[.,;:]+$/.test(text)) orphans.push(text);
    }
    expect(orphans).toEqual([]);
  });

  // #6578: the first-run card says what a connection can be and leads to the importers.
  it("names what a connection can be", () => {
    useAppStore.setState({ connectionTypes: REGISTRY });
    try {
      render();
      // #8469: every registered type, remote desktops and containers too.
      expect(query("connections-empty-state")!.textContent).toContain(
        "Save your local shell, serial port, SSH, Telnet, Docker, WSL, FTP, VNC and RDP " +
          "connections, and open each one again in one click."
      );
    } finally {
      useAppStore.setState({ connectionTypes: [] });
    }
  });

  it("follows the registry: a type it lacks is not named, a mock type never (#8469)", () => {
    useAppStore.setState({
      connectionTypes: [
        { typeId: "ssh", displayName: "SSH" },
        { typeId: "rdp", displayName: "RDP" },
        { typeId: "mock-remote-desktop", displayName: "Mock Remote Desktop" },
      ] as ConnectionTypeInfo[],
    });
    try {
      render();
      const text = query("connections-empty-state")!.textContent ?? "";
      expect(text).toContain("Save your SSH and RDP connections");
      expect(text).not.toMatch(/mock|WSL/i);
    } finally {
      useAppStore.setState({ connectionTypes: [] });
    }
  });

  it("names no types while the registry has not loaded, rather than a few (#8469)", () => {
    render();
    expect(query("connections-empty-state")!.textContent).toContain(connectionsPurpose(""));
    expect(connectionsPurpose("")).toBe(
      "Save the hosts, devices and desktops you connect to, and open each one again in one click."
    );
  });

  it("offers Import from another tool… under the button", () => {
    const onImport = vi.fn();
    act(() => {
      root.render(<ConnectionsEmptyState onNewConnection={vi.fn()} onImport={onImport} />);
    });
    const link = query("connections-empty-import")!;
    expect(link.textContent).toBe("Import from another tool…");
    expect(link.className).not.toContain("ui-btn--primary");
    act(() => link.click());
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  // #9106: the welcome beside it already makes the pitch and offers the first steps.
  it("collapses to the compact line while the window shows the first-run welcome", () => {
    act(() => {
      root.render(
        <ConnectionsEmptyState onNewConnection={vi.fn()} onImport={vi.fn()} primaryInWindow />
      );
    });
    const empty = query("connections-empty-state")!;
    expect(empty.className).toContain("connections-empty--compact");
    expect(empty.textContent).toBe(COMPACT_EMPTY_TEXT);
    expect(empty.querySelector("button")).toBeNull();
    expect(query("connections-empty-new-connection")).toBeNull();
    expect(query("connections-empty-import")).toBeNull();
  });

  it("keeps New connection primary when the window has tabs", () => {
    render();
    expect(query("connections-empty-new-connection")!.className).toContain("ui-btn--primary");
  });
});
