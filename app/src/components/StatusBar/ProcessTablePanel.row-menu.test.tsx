/**
 * The Processes dialog's row menu (#10077): a process's signal is sent from
 * its row's shared "…" menu ("Send signal…"), never from a red button on every
 * row. The menu opens the existing confirm with SIGTERM preselected, and the
 * row's keys are the ones every list shares: Shift+F10 opens the menu, Delete
 * opens the same confirm.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { ProcessTablePanel } from "./ProcessTablePanel";
import { TooltipProvider } from "@/components/ui/Tooltip";
import type { ProcessInfo, ProcessListing } from "@/types/monitoring";
import {
  chooseMenuItem,
  closeMenus,
  entriesByMoreButton,
  entriesByRightClick,
  entriesByShiftF10,
  keyDown,
  openMoreMenu,
  pressOnRow,
} from "@/test/rowMenuContract";

const listProcesses = vi.fn();
const killProcess = vi.fn();

vi.mock("@/services/api", () => ({
  listProcesses: (...args: unknown[]) => listProcesses(...args),
  killProcess: (...args: unknown[]) => killProcess(...args),
}));

vi.mock("@/utils/platform", () => ({
  getPlatform: () => "linux",
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  failure: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@/components/ui/Toast", () => ({
  toast: toastMock,
}));

const SAMPLE: ProcessInfo[] = [
  {
    pid: 4321,
    name: "firefox",
    user: "alice",
    cpuPercent: 12.5,
    memoryPercent: 3.4,
    memoryKb: null,
  },
  { pid: 1, name: "systemd", user: "root", cpuPercent: 0.1, memoryPercent: 0.2, memoryKb: null },
];

function listing(processes: ProcessInfo[]): ProcessListing {
  return { processes, rankedBy: "cpu", limit: 50, queryApplied: true, cpuIsAverage: false };
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const row = (pid: number) => byTestId(`process-row-${pid}`) as HTMLElement;

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <ProcessTablePanel
          open
          host="myhost"
          sessionId="sess-1"
          connectionType="ssh"
          onOpenChange={() => {}}
        />
      </TooltipProvider>
    );
  });
  await flush();
}

describe("ProcessTablePanel — the row menu (#10077)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    listProcesses.mockResolvedValue(listing(SAMPLE));
    killProcess.mockResolvedValue(undefined);
  });

  afterEach(() => {
    closeMenus();
    act(() => root.unmount());
    container.remove();
  });

  it("shows no per-row Kill button and no danger control at rest", async () => {
    await render();
    expect(byTestId("process-kill-4321")).toBeNull();
    const body = byTestId("process-table-body") as HTMLElement;
    expect(body.querySelector(".ui-button--danger, [data-variant='danger']")).toBeNull();
    expect(body.querySelector('[aria-label^="Kill "]')).toBeNull();
  });

  it("gives each row the shared … button, revealed on hover or focus", async () => {
    await render();
    const more = byTestId("process-more-4321") as HTMLElement;
    expect(more).not.toBeNull();
    expect(more.getAttribute("aria-label")).toBe("More actions for firefox");
    expect(more.classList.contains("ui-row-actions")).toBe(true);
    expect(row(4321).classList.contains("ui-row-reveal")).toBe(true);
  });

  it("the …, right-click and Shift+F10 menus offer the same items", async () => {
    await render();
    const expected = ["Send signal…", "---", "Copy PID", "Copy row"];
    expect(entriesByMoreButton(row(4321))).toEqual(expected);
    expect(entriesByRightClick(row(4321))).toEqual(expected);
    expect(entriesByShiftF10(row(4321))).toEqual(expected);
  });

  it("Send signal… opens the existing confirm with SIGTERM, and sends only on confirm", async () => {
    await render();
    openMoreMenu(row(4321));
    chooseMenuItem("process-menu-signal-4321");
    await flush();

    expect(killProcess).not.toHaveBeenCalled();
    expect(byTestId("confirm-kill-process-signal")?.textContent).toContain("SIGTERM");
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("firefox");
    expect(dialog?.textContent).toContain("4321");

    await act(async () => byTestId("confirm-kill-process-confirm")?.click());
    await flush();
    expect(killProcess).toHaveBeenCalledWith("sess-1", 4321, "term");
  });

  it("Delete on a focused row opens the same confirm", async () => {
    await render();
    pressOnRow(row(1), "Delete");
    await flush();

    expect(killProcess).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("systemd");
    expect(byTestId("confirm-kill-process-signal")?.textContent).toContain("SIGTERM");
  });

  it("the rows are one Tab stop, and the arrow keys move between them", async () => {
    await render();
    expect(row(4321).tabIndex).toBe(0);
    expect(row(1).tabIndex).toBe(-1);
    act(() => row(4321).focus());
    keyDown(row(4321), "ArrowDown");
    expect(document.activeElement).toBe(row(1));
    expect(row(4321).getAttribute("aria-keyshortcuts")).toContain("Shift+F10");
    expect(row(4321).getAttribute("aria-keyshortcuts")).toContain("Delete");
  });

  it("Copy PID and Copy row put the process on the clipboard", async () => {
    await render();
    openMoreMenu(row(4321));
    chooseMenuItem("process-menu-copy-pid-4321");
    await flush();
    expect(writeText).toHaveBeenLastCalledWith("4321");

    openMoreMenu(row(4321));
    chooseMenuItem("process-menu-copy-row-4321");
    await flush();
    expect(writeText).toHaveBeenLastCalledWith("4321\tfirefox\talice\t12.5\t3.4");
  });

  it("describes the menu, not a Kill button, in the dialog description", async () => {
    await render();
    const panel = byTestId("monitoring-processes-panel");
    expect(panel?.textContent).not.toMatch(/Select Kill/);
    expect(document.body.textContent).toContain("menu to send it a signal");
  });
});
