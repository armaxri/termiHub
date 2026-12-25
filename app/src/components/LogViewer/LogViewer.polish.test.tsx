/**
 * #7019 — Log Viewer polish: copy/save say whether they cover the full or the
 * filtered log, a fully filtered view explains itself, the level chips expose
 * their state, the 2000-entry cap is announced with a way to the log file, and
 * Clear asks first. All log data here is made up.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "@/components/ui";
import type { LogEntry } from "@/types/terminal";
import { MASKED_IDENTIFIERS_NOTE } from "@/utils/exportRedaction";
import { LogViewer, MAX_ENTRIES } from "./LogViewer";
import { copyLabel, saveLabel, scopeDescription, type ExportScope } from "./exportScope";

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

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: vi.fn(),
}));

import { clearLogs, getLogFilePath, getLogs, localOpenFolder } from "@/services/api";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";

const ENTRIES: LogEntry[] = [
  { timestamp: "12:00:00.000", level: "ERROR", target: "termihub::demo", message: "made-up error" },
  {
    timestamp: "12:00:01.000",
    level: "WARN",
    target: "termihub::demo",
    message: "made-up warning",
  },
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

const chip = (level: string) =>
  byTestId<HTMLButtonElement>(`log-viewer-level-${level.toLowerCase()}`);

function menuLabels(): string[] {
  const row = container.querySelector(".log-viewer__entry");
  expect(row).not.toBeNull();
  act(() => {
    row!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  return Array.from(document.querySelectorAll<HTMLElement>("[role='menuitem']")).map(
    (el) => el.textContent?.trim() ?? ""
  );
}

describe("export scope labels (#7019)", () => {
  const all: ExportScope = { filtered: false, shown: 44, hidden: 0 };
  const some: ExportScope = { filtered: true, shown: 3, hidden: 41 };

  it("names the full log when nothing is filtered", () => {
    expect(copyLabel(all)).toBe("Copy all (44)");
    expect(saveLabel(all)).toBe("Save all (44)…");
    expect(scopeDescription(all)).toBe("All 44 entries.");
  });

  it("names the shown entries and what was left out when filtered", () => {
    expect(copyLabel(some)).toBe("Copy shown entries (3)");
    expect(saveLabel(some)).toBe("Save shown entries (3)…");
    expect(scopeDescription(some)).toBe(
      "3 entries shown; 41 hidden by the current filters were left out."
    );
  });
});

describe("LogViewer polish (#7019)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    vi.mocked(getLogs).mockResolvedValue(ENTRIES);
    vi.mocked(clearLogs).mockResolvedValue(undefined);
    vi.mocked(writeText).mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("level chips are a group of aria-pressed toggles", async () => {
    await renderViewer();
    const group = container.querySelector("[role='group']");
    expect(group?.getAttribute("aria-label")).toBe("Show log levels");
    for (const level of ["ERROR", "WARN", "INFO", "DEBUG"]) {
      expect(chip(level)?.getAttribute("aria-pressed")).toBe("true");
    }

    await click(chip("DEBUG"));

    expect(chip("DEBUG")?.getAttribute("aria-pressed")).toBe("false");
    expect(chip("DEBUG")?.title).toBe("Show DEBUG entries");
    expect(chip("INFO")?.title).toBe("Hide INFO entries");
    // The on state has a check mark, not only an opacity change.
    expect(chip("INFO")?.querySelector("svg")).not.toBeNull();
    expect(chip("DEBUG")?.querySelector("svg")).toBeNull();
  });

  it("labels copy and save as the full log when nothing is filtered", async () => {
    await renderViewer();

    expect(byTestId("log-viewer-copy")?.getAttribute("aria-label")).toBe("Copy all (4)");
    expect(byTestId("log-viewer-save")?.getAttribute("aria-label")).toBe("Save all (4)…");
    expect(byTestId("log-viewer-count")?.textContent).toBe("4 entries");
    expect(menuLabels()).toEqual(["Copy entry", "Copy all (4)", "Save all (4)…"]);
  });

  it("labels copy and save as the shown entries while a filter is active", async () => {
    await renderViewer();
    await click(chip("DEBUG"));

    expect(byTestId("log-viewer-copy")?.getAttribute("aria-label")).toBe("Copy shown entries (3)");
    expect(byTestId("log-viewer-save")?.getAttribute("aria-label")).toBe("Save shown entries (3)…");
    expect(byTestId("log-viewer-count")?.textContent).toBe("3 of 4 entries");
    expect(menuLabels()).toEqual([
      "Copy entry",
      "Copy shown entries (3)",
      "Save shown entries (3)…",
    ]);
  });

  it("the toolbar Copy copies the shown entries and its toast says they are filtered", async () => {
    const successSpy = vi.spyOn(toast, "success");
    await renderViewer();
    await click(chip("DEBUG"));

    await click(byTestId("log-viewer-copy"));

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = vi.mocked(writeText).mock.calls[0][0];
    expect(copied).toContain("made-up error");
    expect(copied).not.toContain("made-up debug");
    expect(successSpy).toHaveBeenCalledWith("Shown log entries copied", {
      description: `3 entries shown; 1 hidden by the current filters were left out. ${MASKED_IDENTIFIERS_NOTE}`,
    });
  });

  it("the toolbar Copy says it copied all entries when nothing is filtered", async () => {
    const successSpy = vi.spyOn(toast, "success");
    await renderViewer();

    await click(byTestId("log-viewer-copy"));

    expect(successSpy).toHaveBeenCalledWith("Logs copied", {
      description: `All 4 entries. ${MASKED_IDENTIFIERS_NOTE}`,
    });
  });

  it("a filtered save says so in the dialog title, file name and toast", async () => {
    const successSpy = vi.spyOn(toast, "success");
    vi.mocked(save).mockResolvedValue("/tmp/made-up.txt");
    vi.mocked(writeTextFile).mockResolvedValue(undefined);
    await renderViewer();
    const search = container.querySelector<HTMLInputElement>(
      "input[aria-label='Search log entries']"
    );
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(search, "warning");
      search!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
    // While searching, the count is the one search count (#8578).
    expect(byTestId("log-viewer-count")?.textContent).toBe("1 match");

    await click(byTestId("log-viewer-save"));

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Save shown log entries",
        defaultPath: "termihub-logs-filtered.txt",
      })
    );
    expect(successSpy).toHaveBeenCalledWith("Shown log entries saved", {
      description: `/tmp/made-up.txt. 1 entry shown; 3 hidden by the current filters were left out. ${MASKED_IDENTIFIERS_NOTE}`,
    });
  });

  it("explains a fully filtered view and Show all levels brings every entry back", async () => {
    await renderViewer();
    for (const level of ["ERROR", "WARN", "INFO", "DEBUG"]) await click(chip(level));

    expect(byTestId("log-viewer-empty")).toBeNull();
    const empty = byTestId("log-viewer-filtered-empty");
    expect(empty?.textContent).toContain("4 entries hidden by the current filters");
    expect(byTestId<HTMLButtonElement>("log-viewer-copy")?.disabled).toBe(true);
    expect(byTestId<HTMLButtonElement>("log-viewer-save")?.disabled).toBe(true);

    const showAll = Array.from(empty!.querySelectorAll("button")).find(
      (b) => b.textContent === "Show all levels"
    );
    await click(showAll ?? null);

    expect(byTestId("log-viewer-filtered-empty")).toBeNull();
    expect(container.querySelectorAll(".log-viewer__entry")).toHaveLength(4);
    expect(chip("DEBUG")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("says No log entries only when there really are none", async () => {
    vi.mocked(getLogs).mockResolvedValue([]);
    await renderViewer();

    expect(byTestId("log-viewer-empty")?.textContent).toContain("No log entries");
    expect(byTestId("log-viewer-filtered-empty")).toBeNull();
    expect(byTestId<HTMLButtonElement>("log-viewer-clear")?.disabled).toBe(true);
  });

  it("asks before Clear, and Cancel keeps every entry", async () => {
    await renderViewer();

    await click(byTestId("log-viewer-clear"));
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain(
      "Clear 4 entries from this view? They are still in the log file."
    );
    expect(clearLogs).not.toHaveBeenCalled();

    await click(byTestId("log-viewer-clear-cancel"));
    expect(clearLogs).not.toHaveBeenCalled();
    expect(container.querySelectorAll(".log-viewer__entry")).toHaveLength(4);

    await click(byTestId("log-viewer-clear"));
    await click(byTestId("log-viewer-clear-confirm"));
    expect(clearLogs).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll(".log-viewer__entry")).toHaveLength(0);
  });

  it("has no cap notice while nothing was dropped", async () => {
    await renderViewer();
    expect(byTestId("log-viewer-cap-notice")).toBeNull();
  });

  it("announces dropped lines at the cap and opens the log folder", async () => {
    const many: LogEntry[] = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({
      timestamp: `12:00:00.${String(i).padStart(3, "0")}`,
      level: "INFO",
      target: "termihub::demo",
      message: `made-up line ${i}`,
    }));
    vi.mocked(getLogs).mockResolvedValue(many);
    vi.mocked(getLogFilePath).mockResolvedValue("/home/demo/.local/share/termihub/termihub.log");
    vi.mocked(localOpenFolder).mockResolvedValue(undefined);
    await renderViewer();

    const notice = byTestId("log-viewer-cap-notice");
    expect(notice?.textContent).toContain(
      `Showing the latest ${MAX_ENTRIES} entries. Older lines are in the log file.`
    );
    expect(byTestId("log-viewer-count")?.textContent).toBe(`${MAX_ENTRIES} entries`);

    await click(byTestId("log-viewer-open-log-folder"));
    expect(localOpenFolder).toHaveBeenCalledWith("/home/demo/.local/share/termihub");
  });
});
