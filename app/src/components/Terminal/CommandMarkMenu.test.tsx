/**
 * The command mark's menu (#9862): a click on a mark opens a menu that copies
 * or selects that command's output (not only the last command's), copies the
 * command line, and shows the exit code and run time as a read-only line.
 * Run against the real xterm buffer and tracker, so the copied text is what
 * the terminal holds.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Terminal as XTerm } from "@xterm/xterm";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "@/components/ui/Toast";
import { CommandMarkTracker, OSC_133 } from "@/services/commandMarks";
import { closeCommandMarkMenu, openCommandMarkMenu } from "@/services/commandMarkMenu";
import { getActionAccelerator } from "@/services/keybindings";
import { CommandMarkMenu } from "./CommandMarkMenu";

const ESC = "\x1b";
const BEL = "\x07";
const A = `${ESC}]133;A${BEL}`;
const B = `${ESC}]133;B${BEL}`;
const C = `${ESC}]133;C${BEL}`;
const D = (code: number) => `${ESC}]133;D;${code}${BEL}`;
const cycle = (command: string, output: string, code: number) =>
  `${A}$ ${B}${command}\r\n${C}${output}${D(code)}`;

function write(term: XTerm, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, () => resolve()));
}

let term: XTerm;
let host: HTMLDivElement;
let tracker: CommandMarkTracker;
let container: HTMLDivElement;
let root: Root;
let clock = 0;

beforeEach(async () => {
  vi.clearAllMocks();
  term = new XTerm({ cols: 40, rows: 10, scrollback: 100, allowProposedApi: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  term.open(host);
  tracker = new CommandMarkTracker(term, { decorations: false, now: () => clock });
  term.parser.registerOscHandler(OSC_133, tracker.handleOsc);
  // rows 0-2: `ls` printed two lines; rows 3-4: `false` printed nothing, failed
  // after 1.2s; row 5: the next prompt.
  await write(term, cycle("ls -la", "alpha\r\nbeta\r\n", 0));
  await write(term, `${A}$ ${B}false\r\n${C}`);
  clock += 1_234;
  await write(term, D(2));
  await write(term, `${A}$ ${B}`);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<CommandMarkMenu />));
});

afterEach(() => {
  act(() => closeCommandMarkMenu());
  act(() => root.unmount());
  container.remove();
  tracker.dispose();
  term.dispose();
  host.remove();
});

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function openFor(line: number) {
  const command = tracker.commandAtLine(line);
  expect(command).not.toBeNull();
  act(() =>
    openCommandMarkMenu({
      tracker,
      command: command!,
      anchor: { left: 0, top: 0, width: 5, height: 16 },
    })
  );
}

function select(testId: string) {
  act(() => {
    q(testId)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("CommandMarkMenu (#9862)", () => {
  it("shows nothing until a mark asks for it", () => {
    expect(q("command-mark-menu")).toBeNull();
  });

  it("copies an earlier command's output, not the last one's, and says so", async () => {
    const success = vi.spyOn(toast, "success");
    openFor(0);
    expect(q("command-mark-menu")).not.toBeNull();
    select("command-mark-menu-copy-output");
    await act(async () => {});
    expect(writeText).toHaveBeenCalledWith("alpha\nbeta");
    expect(success).toHaveBeenCalledWith("Copied 2 lines");
    expect(q("command-mark-menu")).toBeNull();
  });

  it("selects that command's output in the terminal", () => {
    openFor(1);
    select("command-mark-menu-select-output");
    expect(term.getSelection().replace(/\s+$/, "")).toBe("alpha\nbeta");
  });

  it("copies the command line", async () => {
    const success = vi.spyOn(toast, "success");
    openFor(0);
    select("command-mark-menu-copy-command");
    await act(async () => {});
    expect(writeText).toHaveBeenCalledWith("ls -la");
    expect(success).toHaveBeenCalledWith("Copied the command");
  });

  it("names the exit code and run time on a read-only line", () => {
    openFor(3);
    const outcome = q("command-mark-menu-outcome")!;
    expect(outcome.textContent).toBe("Exit code 2 · 1.2s");
    expect(outcome.getAttribute("role")).not.toBe("menuitem");
  });

  it("keeps the output rows off, saying why, for a command that printed nothing", () => {
    openFor(3);
    for (const id of ["command-mark-menu-copy-output", "command-mark-menu-select-output"]) {
      const row = q(id)!;
      expect(row.getAttribute("aria-disabled")).toBe("true");
      expect(row.textContent).toContain("The command printed nothing");
    }
    select("command-mark-menu-copy-output");
    expect(writeText).not.toHaveBeenCalled();
  });

  describe("moving to the command before or after (#10231)", () => {
    it("lists Go to previous/next command with their keys", () => {
      openFor(3);
      const prev = q("command-mark-menu-previous-command")!;
      const next = q("command-mark-menu-next-command")!;
      expect(prev.textContent).toContain("Go to previous command");
      expect(next.textContent).toContain("Go to next command");
      const prevKey = getActionAccelerator("jump-prev-prompt");
      const nextKey = getActionAccelerator("jump-next-prompt");
      expect(prevKey).not.toBeNull();
      expect(prev.textContent).toContain(prevKey!);
      expect(next.textContent).toContain(nextKey!);
    });

    it("sits above the outcome line", () => {
      openFor(3);
      const rows = [...q("command-mark-menu")!.querySelectorAll("[data-testid]")].map((el) =>
        el.getAttribute("data-testid")
      );
      expect(rows.indexOf("command-mark-menu-previous-command")).toBeGreaterThan(-1);
      expect(rows.indexOf("command-mark-menu-next-command")).toBeLessThan(
        rows.indexOf("command-mark-menu-outcome")
      );
    });

    it("keeps Previous off at the first command and Next off at the last, saying why", () => {
      openFor(0);
      const prev = q("command-mark-menu-previous-command")!;
      expect(prev.getAttribute("aria-disabled")).toBe("true");
      expect(prev.textContent).toContain("No command before this one");
      expect(q("command-mark-menu-next-command")!.getAttribute("aria-disabled")).not.toBe("true");
      act(() => closeCommandMarkMenu());
      openFor(3);
      const next = q("command-mark-menu-next-command")!;
      expect(next.getAttribute("aria-disabled")).toBe("true");
      expect(next.textContent).toContain("No command after this one");
      expect(q("command-mark-menu-previous-command")!.getAttribute("aria-disabled")).not.toBe(
        "true"
      );
    });

    it("goes to the command before the one the mark stands for", () => {
      const jump = vi.spyOn(tracker, "jumpFromCommand");
      openFor(3);
      const command = tracker.commandAtLine(3);
      select("command-mark-menu-previous-command");
      expect(jump).toHaveBeenCalledWith(command, "previous");
      expect(jump).toHaveLastReturnedWith(true);
      expect(q("command-mark-menu")).toBeNull();
    });

    it("goes to the command after the one the mark stands for", () => {
      const jump = vi.spyOn(tracker, "jumpFromCommand");
      openFor(0);
      select("command-mark-menu-next-command");
      expect(jump).toHaveBeenCalledWith(tracker.commandAtLine(0), "next");
      expect(jump).toHaveLastReturnedWith(true);
    });
  });
});
