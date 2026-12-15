import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { CONNECTIONS_PURPOSE, ConnectionsEmptyState } from "./ConnectionsEmptyState";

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
    render();
    expect(query("connections-empty-state")!.textContent).toContain(CONNECTIONS_PURPOSE);
    expect(CONNECTIONS_PURPOSE).toMatch(/SSH, serial, Telnet and local shell/);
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

  it("steps its button down to secondary while the window's welcome holds the primary", () => {
    const onNewConnection = vi.fn();
    act(() => {
      root.render(<ConnectionsEmptyState onNewConnection={onNewConnection} primaryInWindow />);
    });
    const card = query("connections-empty-state")!;
    expect(card.querySelectorAll(".ui-btn--primary")).toHaveLength(0);
    const button = query("connections-empty-new-connection")!;
    expect(button.className).toContain("ui-btn--secondary");
    act(() => button.click());
    expect(onNewConnection).toHaveBeenCalledTimes(1);
  });

  it("keeps New connection primary when the window has tabs", () => {
    render();
    expect(query("connections-empty-new-connection")!.className).toContain("ui-btn--primary");
  });
});
