import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { RecentSessionItem } from "./RecentSessionItem";
import { t } from "@/i18n/catalog";
import { withTooltip } from "@/test/tooltip";
import type { SessionHistoryEntry } from "@/types/sessionHistory";
import {
  chooseMenuItem,
  entriesByMoreButton,
  entriesByRightClick,
  openMenuEntries,
  openMoreMenu,
} from "@/test/rowMenuContract";

const KEY = "ssh:admin@prod:22";

function entry(overrides: Partial<SessionHistoryEntry> = {}): SessionHistoryEntry {
  return {
    dedupKey: KEY,
    title: "admin@prod",
    connectionType: "ssh",
    config: { type: "ssh", config: { host: "prod", username: "admin", port: 22 } },
    firstUsed: 0,
    lastUsed: Date.now(),
    useCount: 1,
    pinned: false,
    promoted: false,
    ...overrides,
  };
}

function handlers() {
  return {
    onConnect: vi.fn(),
    onConnectInNewPanel: vi.fn(),
    onTogglePin: vi.fn(),
    onSaveAsConnection: vi.fn(),
    onCopyString: vi.fn(),
    onRemove: vi.fn(),
  };
}

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function render(e: SessionHistoryEntry, h = handlers()) {
  act(() => {
    root.render(withTooltip(<RecentSessionItem entry={e} {...h} />));
  });
  return h;
}

describe("RecentSessionItem", () => {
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

  const tooltip = () => query(`recent-session-${KEY}`)?.getAttribute("aria-description") ?? "";

  it("renders the title only; the type and last use are in the tooltip (#5770)", () => {
    render(entry());
    expect(query(`recent-session-name-${KEY}`)?.textContent).toBe("admin@prod");
    expect(query(`recent-session-type-${KEY}`)).toBeNull();
    expect(query(`recent-session-meta-${KEY}`)).toBeNull();
    expect(tooltip()).toMatch(/^SSH\nLast used /);
  });

  it("puts the use-count in the tooltip only when connected more than once", () => {
    render(entry({ useCount: 4 }));
    expect(tooltip()).toContain("Used 4 times");
    expect(query(`recent-session-${KEY}`)?.textContent).not.toContain("4");
  });

  it("omits the use-count for a single connection", () => {
    render(entry({ useCount: 1 }));
    expect(tooltip()).not.toContain("Used");
  });

  it("marks a pinned entry and puts its saved state in the tooltip", () => {
    render(entry({ pinned: true, promoted: true }));
    openMoreMenu(query(`recent-session-${KEY}`)!);
    expect(openMenuEntries()).toContain("Unpin");
    // One mark after the name, the pin icon (#8147), and the first tooltip line.
    expect(query(`recent-session-meta-${KEY}`)?.getAttribute("aria-label")).toBe("Pinned");
    expect(query(`recent-session-meta-${KEY}`)?.querySelector("svg")).not.toBeNull();
    expect(tooltip().split("\n")[0]).toBe("Pinned");
    expect(query(`recent-session-${KEY}`)?.getAttribute("aria-label")).toBe("admin@prod, Pinned");
    expect(query(`recent-session-${KEY}`)?.textContent).not.toContain("Saved");
    expect(tooltip()).toContain("Saved as a connection");
  });

  it("is the shared tree row: one line, a 16px type icon, Connect as its hover action (#8147)", () => {
    render(entry());
    const row = query(`recent-session-${KEY}`)!;
    expect(row.getAttribute("role")).toBe("treeitem");
    expect(row.closest(".tree-list-row")).not.toBeNull();
    expect(row.querySelector("svg")?.getAttribute("width")).toBe("16");
    // Connect is the Connections ▷, beside the row and revealed like it.
    const connect = query(`recent-session-connect-${KEY}`)!;
    expect(row.contains(connect)).toBe(false);
    expect(connect.classList.contains("connection-tree__connect")).toBe(true);
    expect(connect.classList.contains("ui-row-actions")).toBe(true);
    expect(connect.getAttribute("tabindex")).toBe("-1");
    expect(connect.getAttribute("aria-label")).toBe("Connect to admin@prod");
  });

  it("labels the pin action Pin to top for an unpinned entry", () => {
    render(entry({ pinned: false }));
    openMoreMenu(query(`recent-session-${KEY}`)!);
    expect(openMenuEntries()).toContain("Pin to top");
  });

  it("connects (with the entry) via the inline action and on row double-click", () => {
    const h = render(entry());
    act(() => query(`recent-session-connect-${KEY}`)?.click());
    expect(h.onConnect).toHaveBeenCalledWith(expect.objectContaining({ dedupKey: KEY }));

    h.onConnect.mockClear();
    act(() => {
      query(`recent-session-${KEY}`)?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(h.onConnect).toHaveBeenCalledWith(expect.objectContaining({ dedupKey: KEY }));
  });

  it("wires the menu's pin and remove to their handlers", () => {
    const h = render(entry());
    openMoreMenu(query(`recent-session-${KEY}`)!);
    chooseMenuItem(`recent-session-menu-pin-${KEY}`);
    expect(h.onTogglePin).toHaveBeenCalledWith(expect.objectContaining({ dedupKey: KEY }));
    openMoreMenu(query(`recent-session-${KEY}`)!);
    chooseMenuItem(`recent-session-menu-remove-${KEY}`);
    expect(h.onRemove).toHaveBeenCalledWith(expect.objectContaining({ dedupKey: KEY }));
  });

  it("opens one menu by right-click and …, Remove from history last (#7908)", () => {
    render(entry());
    const row = query(`recent-session-${KEY}`)!;
    const entries = entriesByRightClick(row);
    expect(entriesByMoreButton(row)).toEqual(entries);
    expect(entries.map((e) => e.replace(/(Enter|Delete)$/, ""))).toEqual([
      "Connect",
      "Connect in new panel",
      "---",
      "Pin to top",
      "Save as new connection…",
      "Copy connection string",
      "---",
      "Remove from history",
    ]);
  });

  it("labels Save as new connection… as the palette and searches do (#10297)", () => {
    render(entry());
    const row = query(`recent-session-${KEY}`)!;
    expect(entriesByRightClick(row)).toContain(t("connection.action.saveAsNew"));
    expect(t("connection.action.saveAsNew")).toBe("Save as new connection…");
  });
});
