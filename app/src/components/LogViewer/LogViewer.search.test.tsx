/**
 * #8574 — the Log Viewer search reads like every other search: the matched
 * part of an entry is highlighted with the shared `MatchText`, a search that
 * hides everything shows the shared no-results state naming the query, Clear
 * search and Show all levels are separate ways back, and Cmd/Ctrl+F focuses
 * the search. All log data here is made up.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { LogEntry } from "@/types/terminal";
import { LogViewer } from "./LogViewer";

vi.mock("@/services/api", () => ({
  getLogs: vi.fn(),
  clearLogs: vi.fn(),
  redactDiagnosticText: vi.fn(async (text: string) => text),
  getLogFilePath: vi.fn(),
  localOpenFolder: vi.fn(),
}));

vi.mock("@/services/events", () => ({
  onLogEntry: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({
  onFrontendLog: vi.fn(() => () => {}),
  clearFrontendLogHistory: vi.fn(),
  fireAndForget: vi.fn(),
  frontendLog: vi.fn(),
  frontendWarn: vi.fn(),
  frontendError: vi.fn(),
}));

vi.mock("@/utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/platform")>()),
  isMac: () => false,
}));

import { getLogs } from "@/services/api";

const ENTRIES: LogEntry[] = [
  { timestamp: "12:00:00.000", level: "ERROR", target: "termihub::demo", message: "made-up error" },
  { timestamp: "12:00:01.000", level: "WARN", target: "termihub::ssh", message: "Handshake slow" },
  { timestamp: "12:00:02.000", level: "INFO", target: "termihub::demo", message: "made-up info" },
  { timestamp: "12:00:03.000", level: "DEBUG", target: "termihub::demo", message: "made-up debug" },
];

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderViewer(): Promise<void> {
  await act(async () => root.render(<LogViewer isVisible={true} />));
  await flush();
}

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

async function click(el: HTMLElement | null): Promise<void> {
  expect(el).not.toBeNull();
  await act(async () => el!.click());
  await flush();
}

const searchField = () => byTestId<HTMLInputElement>("log-viewer-search")!;
const chip = (level: string) =>
  byTestId<HTMLButtonElement>(`log-viewer-level-${level.toLowerCase()}`);
const rows = () => container.querySelectorAll(".log-viewer__entry");

async function typeSearch(text: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(searchField(), text);
    searchField().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

async function key(target: Element, init: KeyboardEventInit): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event);
  });
  await flush();
  return event;
}

describe("LogViewer search (#8574)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    vi.mocked(getLogs).mockResolvedValue(ENTRIES);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("highlights the part of each entry the search matched", async () => {
    await renderViewer();
    expect(container.querySelector("mark.search-match")).toBeNull();

    await typeSearch("handshake");
    expect(rows()).toHaveLength(1);
    const marks = Array.from(container.querySelectorAll("mark.search-match"));
    // Case-insensitive, and the mark keeps the entry's own casing.
    expect(marks.map((m) => m.textContent)).toEqual(["Handshake"]);
    expect(container.querySelector(".log-viewer__message")?.textContent).toBe("Handshake slow");
  });

  it("highlights a match in the target column too", async () => {
    await renderViewer();
    await typeSearch("ssh");
    expect(rows()).toHaveLength(1);
    const mark = container.querySelector(".log-viewer__target mark.search-match");
    expect(mark?.textContent).toBe("ssh");
  });

  it("a search that matches nothing names the query and Clear search keeps the levels", async () => {
    await renderViewer();
    await click(chip("DEBUG"));
    await typeSearch("no-such-token");

    const state = byTestId("log-viewer-no-match");
    expect(state?.textContent).toContain("No log entries match");
    expect(byTestId("sidebar-no-results-query")?.textContent).toBe("“no-such-token”.");
    expect(byTestId("log-viewer-filtered-empty")).toBeNull();

    await click(byTestId("log-viewer-no-match-clear"));
    expect(searchField().value).toBe("");
    expect(byTestId("log-viewer-no-match")).toBeNull();
    // DEBUG stays off: Clear search only clears the search.
    expect(chip("DEBUG")?.getAttribute("aria-pressed")).toBe("false");
    expect(rows()).toHaveLength(3);
  });

  it("offers Show all levels only while the chips narrow the list, and it keeps the search", async () => {
    await renderViewer();
    await typeSearch("no-such-token");
    expect(byTestId("log-viewer-no-match")).not.toBeNull();
    expect(byTestId("log-viewer-show-all-levels")).toBeNull();

    await typeSearch("handshake");
    await click(chip("WARN"));
    expect(byTestId("log-viewer-no-match")?.textContent).toContain("“handshake”.");

    await click(byTestId("log-viewer-show-all-levels"));
    expect(chip("WARN")?.getAttribute("aria-pressed")).toBe("true");
    expect(searchField().value).toBe("handshake");
    expect(rows()).toHaveLength(1);
  });

  it("with no search, the levels alone hiding everything offer Show all levels", async () => {
    await renderViewer();
    for (const level of ["ERROR", "WARN", "INFO", "DEBUG"]) await click(chip(level));

    expect(byTestId("log-viewer-no-match")).toBeNull();
    expect(byTestId("log-viewer-filtered-empty")?.textContent).toContain(
      "4 entries hidden by the current filters"
    );
    await click(byTestId("log-viewer-show-all-levels"));
    expect(rows()).toHaveLength(4);
  });

  it("Ctrl+F anywhere in the Log Viewer focuses the search and selects its text", async () => {
    await renderViewer();
    await typeSearch("made");
    searchField().blur();
    const chipEl = chip("INFO")!;
    chipEl.focus();

    const event = await key(chipEl, { key: "f", ctrlKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(searchField());
    expect(searchField().selectionStart).toBe(0);
    expect(searchField().selectionEnd).toBe("made".length);
  });

  it("leaves other modifier combinations alone", async () => {
    await renderViewer();
    const chipEl = chip("INFO")!;
    chipEl.focus();
    const event = await key(chipEl, { key: "f", ctrlKey: true, shiftKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(chipEl);
  });

  it("Escape in the field clears the search", async () => {
    await renderViewer();
    await typeSearch("handshake");
    const event = await key(searchField(), { key: "Escape" });
    expect(event.defaultPrevented).toBe(true);
    expect(searchField().value).toBe("");
    expect(rows()).toHaveLength(4);
  });

  it("announces its keys", async () => {
    await renderViewer();
    expect(searchField().getAttribute("aria-keyshortcuts")).toBe("Escape Control+F Meta+F");
  });
});
