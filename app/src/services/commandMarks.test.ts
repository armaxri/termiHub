/**
 * OSC 133 command-mark tracking (#3415), exercised against the REAL
 * xterm.js parser and buffer (jsdom) so marker positions, scrollback trimming,
 * selection and buffer readback are the library's own behaviour, not a mock's.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Terminal as XTerm } from "@xterm/xterm";
import { SerializeAddon } from "@xterm/addon-serialize";
import type { LogEntry } from "@/types/terminal";
import { onFrontendLog } from "@/utils/frontendLog";
import { terminalHoverTipText } from "@/services/terminalHoverTip";
import { closeCommandMarkMenu, useCommandMarkMenuStore } from "@/services/commandMarkMenu";
import {
  commandMarkLabel,
  commandMarkRows,
  formatCommandDuration,
  type CommandMarkTerminal,
  type CommandMarksSnapshot,
  CommandMarkTracker,
  COMMAND_MARK_ACTIONS,
  DEFAULT_MAX_COMMAND_RECORDS,
  NO_COMMAND_MARKS_REASON,
  OSC_133,
  PROMPT_FLASH_MS,
  getCommandMarkTracker,
  parseOsc133,
  registerCommandMarkTracker,
} from "./commandMarks";

const ESC = "\x1b";
const BEL = "\x07";
const A = `${ESC}]133;A${BEL}`;
const B = `${ESC}]133;B${BEL}`;
const C = `${ESC}]133;C${BEL}`;
const D = (code?: number) => `${ESC}]133;D${code === undefined ? "" : `;${code}`}${BEL}`;

/** One full prompt → command → output → finish cycle, as bash emits it. */
function cycle(command: string, output: string, code: number): string {
  return `${A}$ ${B}${command}\r\n${C}${output}${D(code)}`;
}

/**
 * jsdom has no layout, so real xterm cannot scroll its viewport there
 * (`scrollToLine` leaves `viewportY` pinned to `baseY`). Navigation tests run the
 * tracker against this view instead: the real terminal's parser, buffer and
 * markers, with a viewport position that `scrollToLine` / `scrollToBottom`
 * move (clamped to `baseY`, exactly like xterm).
 */
function scrollableView(term: XTerm): CommandMarkTerminal & { scrollToLine(line: number): void } {
  let viewportY: number | null = null; // null = pinned to the bottom
  return {
    registerMarker: (offset?: number) => term.registerMarker(offset),
    registerDecoration: (options) => term.registerDecoration(options),
    get cols() {
      return term.cols;
    },
    select: (column: number, row: number, length: number) => term.select(column, row, length),
    scrollToLine: (line: number) => {
      viewportY = Math.max(0, Math.min(line, term.buffer.active.baseY));
    },
    scrollToBottom: () => {
      viewportY = null;
    },
    get buffer() {
      const real = term.buffer;
      return new Proxy(real, {
        get(target, prop) {
          if (prop !== "active") return Reflect.get(target, prop) as unknown;
          return new Proxy(target.active, {
            get(active, key) {
              if (key === "viewportY") return viewportY ?? active.baseY;
              const value = Reflect.get(active, key) as unknown;
              return typeof value === "function" ? value.bind(active) : value;
            },
          });
        },
      });
    },
  } as CommandMarkTerminal & { scrollToLine(line: number): void };
}

function write(term: XTerm, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, () => resolve()));
}

describe("parseOsc133", () => {
  it("parses the four marks", () => {
    expect(parseOsc133("A")).toEqual({ kind: "A" });
    expect(parseOsc133("B")).toEqual({ kind: "B" });
    expect(parseOsc133("C")).toEqual({ kind: "C" });
    expect(parseOsc133("D")).toEqual({ kind: "D" });
  });

  it("parses exit codes on D", () => {
    expect(parseOsc133("D;0")).toEqual({ kind: "D", exitCode: 0 });
    expect(parseOsc133("D;130")).toEqual({ kind: "D", exitCode: 130 });
    expect(parseOsc133("D;-1")).toEqual({ kind: "D", exitCode: -1 });
    expect(parseOsc133("D;2;aid=123")).toEqual({ kind: "D", exitCode: 2 });
  });

  it("tolerates options appended by newer emitters (fish 4)", () => {
    expect(parseOsc133("A;click_events=1")).toEqual({ kind: "A" });
    expect(parseOsc133("C;cmdline_url=echo%20hi")).toEqual({ kind: "C" });
  });

  it("treats a malformed exit code as unknown", () => {
    expect(parseOsc133("D;abc")).toEqual({ kind: "D" });
    expect(parseOsc133("D;")).toEqual({ kind: "D" });
  });

  it("ignores other kinds and garbage", () => {
    expect(parseOsc133("")).toBeNull();
    expect(parseOsc133("P;k=i")).toBeNull();
    expect(parseOsc133("L")).toBeNull();
    expect(parseOsc133("a")).toBeNull();
  });
});

describe("commandMarkLabel / formatCommandDuration (#5854)", () => {
  it("formats run times by scale", () => {
    expect(formatCommandDuration(0)).toBe("0ms");
    expect(formatCommandDuration(999)).toBe("999ms");
    expect(formatCommandDuration(1_000)).toBe("1.0s");
    expect(formatCommandDuration(9_999)).toBe("9.9s");
    expect(formatCommandDuration(10_000)).toBe("10s");
    expect(formatCommandDuration(183_000)).toBe("3m 03s");
  });

  it("names the outcome and exit code, and the run time when known", () => {
    expect(commandMarkLabel(0)).toBe("Command succeeded · exit code 0");
    expect(commandMarkLabel(130, 61_000)).toBe("Command failed · exit code 130 · took 1m 01s");
    expect(commandMarkLabel(1, Number.NaN)).toBe("Command failed · exit code 1");
  });
});

describe("CommandMarkTracker (real xterm)", () => {
  let term: XTerm;
  let host: HTMLDivElement;
  let tracker: CommandMarkTracker;

  beforeEach(() => {
    term = new XTerm({ cols: 40, rows: 10, scrollback: 1000, allowProposedApi: true });
    host = document.createElement("div");
    document.body.appendChild(host);
    term.open(host);
    tracker = new CommandMarkTracker(term);
    term.parser.registerOscHandler(OSC_133, tracker.handleOsc);
  });

  afterEach(() => {
    tracker.dispose();
    term.dispose();
    host.remove();
  });

  describe("sequence handling", () => {
    it("stays empty and inert when the shell emits no OSC 133", async () => {
      await write(term, "$ ls\r\nfile\r\n$ ");
      expect(tracker.hasMarks()).toBe(false);
      expect(tracker.getCommands()).toEqual([]);
      expect(tracker.jumpToPreviousPrompt()).toBe(false);
      expect(tracker.jumpToNextPrompt()).toBe(false);
      expect(tracker.selectLastCommandOutput()).toBe(false);
      expect(tracker.getLastCommandOutput()).toBeNull();
    });

    it("tracks a full A/B/C/D cycle with its exit code and output lines", async () => {
      await write(term, cycle("echo hi", "hi\r\n", 0));
      await write(term, `${A}$ ${B}`);
      const commands = tracker.getCommands();
      expect(commands).toHaveLength(2);
      expect(commands[0]).toEqual({
        promptLine: 0,
        state: "finished",
        exitCode: 0,
        outputLines: [1, 1],
      });
      expect(commands[1]).toMatchObject({ promptLine: 2, state: "input" });
      expect(tracker.getLastCommandOutput()).toBe("hi");
    });

    it("records non-zero exit codes", async () => {
      await write(term, cycle("false", "", 1));
      await write(term, cycle("grep x", "nope\r\n", 2));
      expect(tracker.getCommands().map((c) => c.exitCode)).toEqual([1, 2]);
    });

    it("ignores a D with no command in flight (first prompt, empty Enter)", async () => {
      // First prompt: bash's hook emits D before the very first A.
      await write(term, `${D(0)}${A}$ ${B}`);
      // Empty Enter: no C, then D + the next prompt.
      await write(term, `\r\n${D(0)}${A}$ ${B}`);
      const commands = tracker.getCommands();
      expect(commands).toHaveLength(2);
      expect(commands.every((c) => c.state === "input" && c.exitCode === undefined)).toBe(true);
    });

    it("collapses a repeated A on the same line (native + injected marks)", async () => {
      await write(term, `${A}${ESC}]133;A;click_events=1${BEL}$ ${B}`);
      expect(tracker.getCommands()).toHaveLength(1);
    });

    it("ignores duplicate C and D marks", async () => {
      await write(term, `${A}$ ${B}ls\r\n${C}${C}out\r\n${D(0)}${D(0)}`);
      const commands = tracker.getCommands();
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatchObject({ state: "finished", exitCode: 0, outputLines: [1, 1] });
    });

    it("closes a command whose D was lost with an unknown exit status", async () => {
      await write(term, `${A}$ ${B}sleep\r\n${C}partial\r\n${A}$ ${B}`);
      const [first, second] = tracker.getCommands();
      expect(first).toMatchObject({ state: "finished", exitCode: undefined, outputLines: [1, 1] });
      expect(second).toMatchObject({ state: "input", promptLine: 2 });
    });

    it("synthesizes a record when marks arrive without A (partial support)", async () => {
      await write(term, `$ ${B}ls\r\n${C}out\r\n${D(0)}`);
      expect(tracker.getCommands()).toEqual([
        { promptLine: 0, state: "finished", exitCode: 0, outputLines: [1, 1] },
      ]);
    });

    it("falls back to the line after the input when C is missing", async () => {
      await write(term, `${A}$ ${B}ls\r\nout1\r\nout2\r\n${D(0)}`);
      const [cmd] = tracker.getCommands();
      expect(cmd).toMatchObject({ state: "finished", exitCode: 0, outputLines: [1, 2] });
      expect(tracker.getLastCommandOutput()).toBe("out1\nout2");
    });

    it("does not treat an empty Enter as a command when C is missing", async () => {
      await write(term, `${A}$ ${B}\r\n${D(0)}${A}$ ${B}`);
      const commands = tracker.getCommands();
      expect(commands[0]).toMatchObject({ exitCode: undefined, outputLines: null });
    });

    it("accepts D without an exit code", async () => {
      await write(term, `${A}$ ${B}x\r\n${C}y\r\n${D()}`);
      expect(tracker.getCommands()[0]).toMatchObject({ state: "finished", exitCode: undefined });
    });

    it("ignores marks while the alternate buffer is active", async () => {
      await write(term, `${ESC}[?1049h${A}${B}${C}${D(0)}`);
      expect(tracker.hasMarks()).toBe(false);
      await write(term, `${ESC}[?1049l`);
    });

    it("never throws on garbage payloads", async () => {
      await write(term, `${ESC}]133;${BEL}${ESC}]133;Z;1${BEL}${ESC}]133;D;x${BEL}`);
      expect(tracker.hasMarks()).toBe(false);
    });
  });

  describe("scrollback trimming", () => {
    it("prunes commands whose prompt was trimmed out of the scrollback", async () => {
      const small = new XTerm({ cols: 20, rows: 5, scrollback: 10, allowProposedApi: true });
      const el = document.createElement("div");
      document.body.appendChild(el);
      small.open(el);
      const t = new CommandMarkTracker(small);
      small.parser.registerOscHandler(OSC_133, t.handleOsc);
      try {
        await write(small, cycle("one", "a\r\n", 0));
        await write(small, cycle("two", "b\r\n", 3));
        expect(t.getCommands()).toHaveLength(2);
        // Push far more than scrollback + rows lines: both prompts are trimmed.
        await write(small, "x\r\n".repeat(40));
        expect(t.getCommands()).toEqual([]);
        expect(t.getLastCommandOutput()).toBeNull();
        // New marks after trimming still work.
        await write(small, cycle("three", "c\r\n", 0));
        expect(t.getCommands()).toHaveLength(1);
        expect(t.getLastCommandOutput()).toBe("c");
      } finally {
        t.dispose();
        small.dispose();
        el.remove();
      }
    });

    it("drops the output of a command whose output start was trimmed", async () => {
      const small = new XTerm({ cols: 20, rows: 5, scrollback: 5, allowProposedApi: true });
      const el = document.createElement("div");
      document.body.appendChild(el);
      small.open(el);
      const t = new CommandMarkTracker(small);
      small.parser.registerOscHandler(OSC_133, t.handleOsc);
      try {
        await write(small, `${A}$ ${B}big\r\n${C}${"line\r\n".repeat(30)}${D(0)}`);
        expect(t.getLastCommandOutput()).toBeNull();
      } finally {
        t.dispose();
        small.dispose();
        el.remove();
      }
    });
  });

  describe("output selection and copy", () => {
    it("returns the last finished command's output, not the running one's", async () => {
      await write(term, cycle("echo a", "alpha\r\nbeta\r\n", 0));
      await write(term, `${A}$ ${B}sleep 9\r\n${C}still running`);
      expect(tracker.getLastCommandOutput()).toBe("alpha\nbeta");
    });

    it("includes a final line without a trailing newline", async () => {
      await write(term, `${A}$ ${B}printf x\r\n${C}no-newline${D(0)}`);
      expect(tracker.getLastCommandOutput()).toBe("no-newline");
    });

    it("rejoins soft-wrapped rows", async () => {
      const long = "0123456789".repeat(6); // 60 chars on a 40-col terminal
      await write(term, cycle("cat", `${long}\r\nnext\r\n`, 0));
      expect(tracker.getLastCommandOutput()).toBe(`${long}\nnext`);
    });

    it("returns null for a command with no output", async () => {
      await write(term, cycle("true", "", 0));
      expect(tracker.getLastCommandOutput()).toBeNull();
      expect(tracker.selectLastCommandOutput()).toBe(false);
    });

    it("selects exactly the last command's output", async () => {
      await write(term, cycle("echo a", "first\r\n", 0));
      await write(term, cycle("echo b", "second\r\nthird\r\n", 0));
      await write(term, `${A}$ ${B}`);
      expect(tracker.selectLastCommandOutput()).toBe(true);
      expect(term.getSelection().replace(/\s+$/, "")).toBe("second\nthird");
    });
  });

  describe("acting on any command (#9862)", () => {
    it("finds the command whose rows hold a line, prompt through output", async () => {
      await write(term, cycle("echo a", "first\r\n", 0)); // rows 0-1
      await write(term, cycle("echo b", "second\r\nthird\r\n", 2)); // rows 2-4
      await write(term, `${A}$ ${B}`); // row 5, not finished
      const first = tracker.commandAtLine(1);
      const second = tracker.commandAtLine(2);
      expect(first).not.toBeNull();
      expect(tracker.commandAtLine(0)).toBe(first);
      expect(tracker.commandAtLine(4)).toBe(second);
      expect(second).not.toBe(first);
      expect(tracker.commandAtLine(5)).toBeNull();
      expect(tracker.commandAtLine(99)).toBeNull();
      expect(second?.exitCode).toBe(2);
    });

    it("copies and selects an earlier command's output, and reads its command line", async () => {
      await write(term, cycle("echo a", "first\r\n", 0));
      await write(term, cycle("echo b", "second\r\nthird\r\n", 0));
      const first = tracker.commandAtLine(0)!;
      expect(tracker.getCommandOutput(first)).toBe("first");
      expect(tracker.getCommandLine(first)).toBe("echo a");
      expect(tracker.selectCommandOutput(first)).toBe(true);
      expect(term.getSelection().replace(/\s+$/, "")).toBe("first");
    });

    it("reports the last finished command, even when it printed nothing", async () => {
      expect(tracker.lastCommand()).toBeNull();
      await write(term, cycle("echo a", "first\r\n", 0));
      await write(term, cycle("true", "", 0));
      const last = tracker.lastCommand();
      expect(last).toBe(tracker.commandAtLine(2));
      expect(tracker.getCommandOutput(last!)).toBeNull();
      expect(tracker.selectCommandOutput(last!)).toBe(false);
    });

    it("forgets a command once it is reset away", async () => {
      await write(term, cycle("echo a", "first\r\n", 0));
      const first = tracker.commandAtLine(0)!;
      tracker.reset();
      expect(tracker.getCommandOutput(first)).toBeNull();
      expect(tracker.getCommandLine(first)).toBeNull();
      expect(tracker.selectCommandOutput(first)).toBe(false);
    });
  });

  describe("prompt navigation", () => {
    let view: ReturnType<typeof scrollableView>;
    let nav: CommandMarkTracker;

    beforeEach(() => {
      view = scrollableView(term);
      nav = new CommandMarkTracker(view);
      term.parser.registerOscHandler(OSC_133, nav.handleOsc);
    });

    afterEach(() => nav.dispose());

    const viewportY = () => view.buffer.active.viewportY;
    const baseY = () => view.buffer.active.baseY;

    /** Fill enough commands that the buffer scrolls (rows = 10). */
    async function fillCommands(n: number): Promise<number[]> {
      for (let i = 0; i < n; i++) {
        await write(term, cycle(`cmd${i}`, `out${i}a\r\nout${i}b\r\n`, i % 2));
      }
      await write(term, `${A}$ ${B}`);
      return nav.getCommands().map((c) => c.promptLine);
    }

    it("jumps back through prompts from the bottom, then forward again", async () => {
      const prompts = await fillCommands(8); // 8 commands x 3 lines + the active prompt
      expect(prompts).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24]);
      expect(viewportY()).toBe(baseY());

      // From the bottom, "previous" skips the (idle) active prompt and lands on
      // the last command's prompt (21). Prompts already on screen cannot scroll
      // further than baseY (15) — the flash highlight shows the target — so the
      // next presses continue from the prompt last jumped to (18, 15), not from
      // the unchanged viewport, until one is above it (12).
      expect(baseY()).toBe(15);
      expect(nav.jumpToPreviousPrompt()).toBe(true);
      expect(viewportY()).toBe(15);
      expect(nav.jumpToPreviousPrompt()).toBe(true);
      expect(viewportY()).toBe(15);
      expect(nav.jumpToPreviousPrompt()).toBe(true);
      expect(viewportY()).toBe(15);
      expect(nav.jumpToPreviousPrompt()).toBe(true);
      expect(viewportY()).toBe(12);

      // Walk all the way to the first prompt; then there is nothing earlier.
      let guard = 0;
      while (nav.jumpToPreviousPrompt() && guard++ < 20) {
        // keep going
      }
      expect(viewportY()).toBe(0);
      expect(nav.jumpToPreviousPrompt()).toBe(false);

      // Forward: each "next" lands on the following prompt…
      expect(nav.jumpToNextPrompt()).toBe(true);
      expect(viewportY()).toBe(3);
      expect(nav.jumpToNextPrompt()).toBe(true);
      expect(viewportY()).toBe(6);
      // …until past the last one, which scrolls back to the bottom.
      guard = 0;
      while (nav.jumpToNextPrompt() && guard++ < 20) {
        // keep going
      }
      expect(viewportY()).toBe(baseY());
      expect(nav.jumpToNextPrompt()).toBe(false);
    });

    it("uses the viewport as the reference after a manual scroll", async () => {
      await fillCommands(8);
      view.scrollToLine(9);
      expect(nav.jumpToPreviousPrompt()).toBe(true);
      expect(viewportY()).toBe(6);

      view.scrollToLine(9); // user scrolls: the last jump no longer applies
      expect(nav.jumpToNextPrompt()).toBe(true);
      expect(viewportY()).toBe(12);
    });

    it("jumps to the running command's own prompt first", async () => {
      await fillCommands(8);
      await write(term, `ls\r\n${C}${"row\r\n".repeat(12)}`);
      const commands = nav.getCommands();
      const running = commands[commands.length - 1];
      expect(running.state).toBe("running");
      expect(nav.jumpToPreviousPrompt()).toBe(true);
      expect(viewportY()).toBe(running.promptLine);
    });

    it("next at the bottom is a no-op", async () => {
      await fillCommands(3);
      expect(nav.jumpToNextPrompt()).toBe(false);
    });

    describe("from a given command (#10231)", () => {
      it("goes to the command before or after the one given, not the viewport's", async () => {
        await fillCommands(8); // command prompts 0..21, the active prompt at 24
        const at = (line: number) => nav.commandAtLine(line)!;
        expect(nav.hasCommandBefore(at(9))).toBe(true);
        expect(nav.jumpFromCommand(at(9), "previous")).toBe(true);
        expect(viewportY()).toBe(6);
        expect(nav.jumpFromCommand(at(3), "next")).toBe(true);
        expect(viewportY()).toBe(6);
        expect(nav.jumpFromCommand(at(0), "next")).toBe(true);
        expect(viewportY()).toBe(3);
      });

      it("has nothing before the first command or after the last one", async () => {
        await fillCommands(8);
        const first = nav.commandAtLine(0)!;
        const last = nav.commandAtLine(21)!;
        expect(nav.hasCommandBefore(first)).toBe(false);
        expect(nav.jumpFromCommand(first, "previous")).toBe(false);
        // The active prompt below the last command ran nothing, so it is no
        // "next command".
        expect(nav.hasCommandAfter(last)).toBe(false);
        expect(nav.jumpFromCommand(last, "next")).toBe(false);
        expect(nav.hasCommandAfter(first)).toBe(true);
        expect(nav.hasCommandBefore(last)).toBe(true);
      });

      it("skips empty Enters, which ran no command", async () => {
        await write(term, cycle("echo a", "a\r\n", 0)); // rows 0-1
        await write(term, `${A}$ ${B}\r\n${D(0)}`); // row 2: empty Enter
        await write(term, cycle("echo b", "b\r\n", 0)); // rows 3-4
        const first = nav.commandAtLine(0)!;
        const second = nav.commandAtLine(3)!;
        const spy = vi.spyOn(view, "scrollToLine");
        expect(nav.jumpFromCommand(second, "previous")).toBe(true);
        expect(spy).toHaveBeenLastCalledWith(0);
        expect(nav.jumpFromCommand(first, "next")).toBe(true);
        expect(spy).toHaveBeenLastCalledWith(3);
      });

      it("continues from the landed command on the next key press", async () => {
        await fillCommands(8);
        expect(nav.jumpFromCommand(nav.commandAtLine(9)!, "previous")).toBe(true);
        expect(viewportY()).toBe(6);
        expect(nav.jumpToPreviousPrompt()).toBe(true);
        expect(viewportY()).toBe(3);
      });

      it("does nothing for a command that went stale", async () => {
        await fillCommands(3);
        const first = nav.commandAtLine(0)!;
        nav.reset();
        expect(nav.hasCommandAfter(first)).toBe(false);
        expect(nav.jumpFromCommand(first, "next")).toBe(false);
      });
    });

    it("flashes the target prompt row and clears the highlight", async () => {
      const spy = vi.spyOn(term, "registerDecoration");
      await fillCommands(4);
      spy.mockClear();
      // Fake timers only after the writes: xterm's write queue runs on timers.
      vi.useFakeTimers();
      try {
        expect(nav.jumpToPreviousPrompt()).toBe(true);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toMatchObject({ width: term.cols });
        const flash = spy.mock.results[0].value as { isDisposed: boolean };
        vi.advanceTimersByTime(PROMPT_FLASH_MS);
        expect(flash.isDisposed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("decorations", () => {
    it("decorates finished commands with a known exit code only", async () => {
      const spy = vi.spyOn(term, "registerDecoration");
      await write(term, cycle("ok", "x\r\n", 0));
      await write(term, cycle("bad", "y\r\n", 1));
      await write(term, `${A}$ ${B}lost\r\n${C}z\r\n${A}$ ${B}`); // unknown exit
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("renders nothing when disabled, and applies retroactively when toggled", async () => {
      tracker.setDecorationsEnabled(false);
      const spy = vi.spyOn(term, "registerDecoration");
      await write(term, cycle("ok", "x\r\n", 0));
      await write(term, cycle("bad", "y\r\n", 1));
      expect(spy).not.toHaveBeenCalled();

      tracker.setDecorationsEnabled(true);
      expect(spy).toHaveBeenCalledTimes(2);
      const decorations = spy.mock.results.map((r) => r.value as { isDisposed: boolean });
      tracker.setDecorationsEnabled(false);
      expect(decorations.every((d) => d.isDisposed)).toBe(true);
    });

    /** Rendered mark elements for each `registerDecoration`, on a tracker with a fake clock. */
    function renderedMarks(clock: { t: number }) {
      const renders: Array<(el: HTMLElement) => void> = [];
      vi.spyOn(term, "registerDecoration").mockImplementation(
        () =>
          ({
            isDisposed: false,
            dispose: () => {},
            onRender: (cb: (el: HTMLElement) => void) => {
              renders.push(cb);
              return { dispose: () => {} };
            },
          }) as never
      );
      const timed = new CommandMarkTracker(term, { now: () => clock.t });
      const osc = term.parser.registerOscHandler(OSC_133, timed.handleOsc);
      const elements = () =>
        renders.map((render) => {
          const el = document.createElement("div");
          render(el);
          return el;
        });
      return {
        elements,
        dispose: () => {
          osc.dispose();
          timed.dispose();
        },
      };
    }

    it("labels each mark with its exit code and run time for the hover tooltip (#5563, #5854)", async () => {
      const clock = { t: 1_000 };
      const marks = renderedMarks(clock);
      try {
        await write(term, `${A}$ ${B}ok\r\n${C}x\r\n`);
        clock.t += 240;
        await write(term, D(0));
        await write(term, `${A}$ ${B}bad\r\n${C}y\r\n`);
        clock.t += 2_345;
        await write(term, D(2));
        const [ok, bad] = marks.elements();
        expect(ok.getAttribute("aria-label")).toBe("Command succeeded · exit code 0 · took 240ms");
        expect(ok.classList.contains("terminal-command-mark--success")).toBe(true);
        expect(bad.getAttribute("aria-label")).toBe("Command failed · exit code 2 · took 2.3s");
        expect(bad.classList.contains("terminal-command-mark--failure")).toBe(true);
        // The class the product run grades OSC 133 presence by stays stable.
        expect(bad.classList.contains("terminal-command-mark")).toBe(true);
        // The label is the mark's accessible name, and its hover text is the
        // shared tooltip (#9861), never a native title.
        for (const el of [ok, bad]) {
          expect(el.getAttribute("role")).toBe("button");
          expect(el.hasAttribute("title")).toBe(false);
          el.dispatchEvent(new MouseEvent("mouseenter"));
          expect(terminalHoverTipText(term)).toBe(el.getAttribute("aria-label"));
          el.dispatchEvent(new MouseEvent("mouseleave"));
          expect(terminalHoverTipText(term)).toBeNull();
        }
      } finally {
        marks.dispose();
      }
    });

    it("opens the mark's menu for its own command on a click or Enter (#9862)", async () => {
      const marks = renderedMarks({ t: 0 });
      try {
        await write(term, cycle("echo a", "first\r\n", 0));
        await write(term, cycle("false", "", 2));
        const [first, second] = marks.elements();
        for (const el of [first, second]) {
          expect(el.getAttribute("tabindex")).toBe("0");
          expect(el.getAttribute("aria-haspopup")).toBe("menu");
        }
        first.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        const opened = useCommandMarkMenuStore.getState().request;
        expect(opened?.tracker.getCommandOutput(opened.command)).toBe("first");
        closeCommandMarkMenu();
        second.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        expect(useCommandMarkMenuStore.getState().request?.command.exitCode).toBe(2);
        closeCommandMarkMenu();
        // A press on the mark is the mark's, never the start of a text selection.
        const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
        second.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
      } finally {
        closeCommandMarkMenu();
        marks.dispose();
      }
    });

    it("leaves the run time out when the shell never marked the output start (#5854)", async () => {
      const marks = renderedMarks({ t: 0 });
      try {
        // B then D with no C: the tracker falls back to the line after the input.
        await write(term, `${A}$ ${B}nocee\r\nz\r\n${D(1)}`);
        expect(marks.elements().map((el) => el.getAttribute("aria-label"))).toEqual([
          "Command failed · exit code 1",
        ]);
      } finally {
        marks.dispose();
      }
    });

    it("spans a wrapped prompt through the command's row (#6321)", async () => {
      const spy = vi.spyOn(term, "registerDecoration");
      // pwsh's long path prompt: wider than the 40 columns, so it wraps and the
      // command sits on the prompt's second row.
      const prompt = `PS /Users/someone/work/git/a/rather/long/path> `;
      expect(prompt.length).toBeGreaterThan(term.cols);
      await write(term, `${A}${prompt}${B}false\r\n${C}${D(1)}`);
      await write(term, `${A}${prompt}${B}true\r\n${C}out\r\n${D(0)}`);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls.map((c) => c[0].height)).toEqual([2, 2]);
    });

    it("spans one row for a prompt that fits", async () => {
      const spy = vi.spyOn(term, "registerDecoration");
      await write(term, cycle("ok", "x\r\n", 0));
      expect(spy.mock.calls[0][0].height).toBe(1);
    });

    it("honours the decorations option at construction", async () => {
      tracker.dispose();
      tracker = new CommandMarkTracker(term, { decorations: false });
      term.parser.registerOscHandler(OSC_133, tracker.handleOsc);
      const spy = vi.spyOn(term, "registerDecoration");
      await write(term, cycle("ok", "x\r\n", 0));
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe("bounded bookkeeping (#4354)", () => {
    /** Spies a registration method and reports how many results are still live. */
    function liveCounter(method: "registerMarker" | "registerDecoration"): () => number {
      const spy = vi.spyOn(term, method);
      return () =>
        spy.mock.results.filter((r) => {
          const value = r.value as { isDisposed: boolean } | undefined;
          return value !== undefined && !value.isDisposed;
        }).length;
    }

    it("merges repeated A/C/D marks on one line into a single record", async () => {
      const liveMarkers = liveCounter("registerMarker");
      const liveDecorations = liveCounter("registerDecoration");
      await write(term, "$ ");
      await write(term, `${A}${C}${D(1)}`.repeat(200));
      expect(tracker.getCommands()).toHaveLength(1);
      expect(liveDecorations()).toBeLessThanOrEqual(1);
      // prompt + output + end at most, never one set per repetition.
      expect(liveMarkers()).toBeLessThanOrEqual(3);
    });

    it("does not create extra records for repeated A/B/C on one line", async () => {
      await write(term, "$ ");
      await write(term, `${A}${B}${C}`.repeat(100));
      await write(term, `${A}${B}`.repeat(100));
      expect(tracker.getCommands()).toHaveLength(1);
    });

    it("still tracks a new command that starts on its own line", async () => {
      await write(term, `${A}${C}${D(1)}`.repeat(5));
      await write(term, `\r\n${cycle("ok", "x\r\n", 0)}`);
      const commands = tracker.getCommands();
      expect(commands).toHaveLength(2);
      expect(commands[1]).toMatchObject({ state: "finished", exitCode: 0 });
    });

    it("caps the record count, disposing the oldest records", async () => {
      tracker.dispose();
      tracker = new CommandMarkTracker(term, { maxRecords: 50 });
      term.parser.registerOscHandler(OSC_133, tracker.handleOsc);
      const liveDecorations = liveCounter("registerDecoration");
      for (let i = 0; i < 200; i++) await write(term, cycle(`c${i}`, "o\r\n", i % 2));
      const commands = tracker.getCommands();
      expect(commands).toHaveLength(50);
      // The newest 50 survive: each cycle spans 2 lines, so 150 * 2 = line 300.
      expect(commands[0].promptLine).toBe(300);
      expect(liveDecorations()).toBe(50);
    });

    it("defaults to a bound of 10,000 records", () => {
      expect(DEFAULT_MAX_COMMAND_RECORDS).toBe(10_000);
    });
  });

  it("dispose() disposes the markers it owns and clears state", async () => {
    await write(term, cycle("ok", "x\r\n", 0));
    tracker.dispose();
    expect(tracker.hasMarks()).toBe(false);
    // Further marks after dispose are ignored.
    await write(term, cycle("again", "y\r\n", 0));
    expect(tracker.hasMarks()).toBe(false);
  });
});

describe("CommandMarkTracker across reset / snapshot replay (#3420)", () => {
  const hosts: HTMLDivElement[] = [];
  const disposables: Array<{ dispose(): void }> = [];

  /** A real, opened xterm with a tracker wired to its OSC 133 handler. */
  function makeTerminal(cols = 40) {
    const term = new XTerm({ cols, rows: 10, scrollback: 1000, allowProposedApi: true });
    const host = document.createElement("div");
    document.body.appendChild(host);
    term.open(host);
    const serializer = new SerializeAddon();
    term.loadAddon(serializer);
    const tracker = new CommandMarkTracker(term);
    term.parser.registerOscHandler(OSC_133, tracker.handleOsc);
    hosts.push(host);
    disposables.push(tracker, term);
    return { term, tracker, serializer };
  }

  afterEach(() => {
    for (const d of disposables.splice(0)) d.dispose();
    for (const h of hosts.splice(0)) h.remove();
  });

  /** Commands as (prompt text, exit code, output text) — width-independent. */
  function describeCommands(term: XTerm, tracker: CommandMarkTracker) {
    return tracker.getCommands().map((c) => ({
      prompt: term.buffer.active.getLine(c.promptLine)?.translateToString(true) ?? "",
      state: c.state,
      exitCode: c.exitCode,
    }));
  }

  const HISTORY =
    cycle("echo one", "one\r\n", 0) +
    cycle("false", "", 1) +
    cycle("cat long", `${"x".repeat(70)}\r\nlast\r\n`, 0) +
    `${A}$ ${B}`;

  it("rebuilds marks after a serialized snapshot is replayed into a fresh xterm", async () => {
    const before = makeTerminal();
    await write(before.term, HISTORY);
    const snapshot = before.tracker.exportSnapshot();
    const serialized = before.serializer.serialize();
    expect(snapshot?.commands).toHaveLength(4);
    // Finished commands carry their run time across the round trip (#5854).
    expect(snapshot?.commands.slice(0, 3).every((c) => typeof c.durationMs === "number")).toBe(
      true
    );
    expect(snapshot?.commands[3].durationMs).toBeUndefined();

    const after = makeTerminal();
    await write(after.term, serialized);
    // The serialized scrollback carries no OSC 133 on its own.
    expect(after.tracker.hasMarks()).toBe(false);
    after.tracker.restoreSnapshot(snapshot);

    const restored = describeCommands(after.term, after.tracker);
    expect(restored.map((c) => c.exitCode)).toEqual([0, 1, 0, undefined]);
    expect(restored.every((c) => c.state === "finished")).toBe(true);
    expect(restored.map((c) => c.prompt)).toEqual(["$ echo one", "$ false", "$ cat long", "$ "]);
    expect(after.tracker.getLastCommandOutput()).toBe(`${"x".repeat(70)}\nlast`);
    // Same buffer rows as before the round trip.
    expect(after.tracker.getCommands().map((c) => c.promptLine)).toEqual(
      before.tracker.getCommands().map((c) => c.promptLine)
    );
    expect(after.tracker.jumpToPreviousPrompt()).toBe(true);
  });

  it("restores the exit-status gutter for restored commands", async () => {
    const before = makeTerminal();
    await write(before.term, HISTORY);
    const snapshot = before.tracker.exportSnapshot();
    const serialized = before.serializer.serialize();

    const after = makeTerminal();
    await write(after.term, serialized);
    const spy = vi.spyOn(after.term, "registerDecoration");
    after.tracker.restoreSnapshot(snapshot);
    // Three finished commands with a known exit code → three gutter marks.
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("survives replay at a different terminal width (reflowed rows)", async () => {
    const before = makeTerminal(40);
    await write(before.term, HISTORY);
    const snapshot = before.tracker.exportSnapshot();
    const serialized = before.serializer.serialize();

    const after = makeTerminal(25);
    await write(after.term, serialized);
    after.tracker.restoreSnapshot(snapshot);

    expect(describeCommands(after.term, after.tracker)).toEqual(
      describeCommands(before.term, before.tracker).map((c) => ({
        ...c,
        state: "finished",
      }))
    );
    expect(after.tracker.getLastCommandOutput()).toBe(`${"x".repeat(70)}\nlast`);
  });

  it("never attributes a live exit status to a restored in-flight command", async () => {
    const before = makeTerminal();
    await write(before.term, `${cycle("ok", "y\r\n", 0)}${A}$ ${B}sleep 9\r\n${C}`);
    const snapshot = before.tracker.exportSnapshot();
    const serialized = before.serializer.serialize();

    const after = makeTerminal();
    await write(after.term, serialized);
    after.tracker.restoreSnapshot(snapshot);
    // The new shell's first prompt reports the exit status of ITS last command.
    await write(after.term, `${D(127)}${A}$ ${B}`);
    const commands = after.tracker.getCommands();
    expect(commands.map((c) => c.exitCode)).toEqual([0, undefined, undefined]);
    expect(commands.map((c) => c.state)).toEqual(["finished", "finished", "input"]);
  });

  it("appends live commands after the restored ones and keeps them navigable", async () => {
    const before = makeTerminal();
    await write(before.term, HISTORY);
    const snapshot = before.tracker.exportSnapshot();
    const serialized = before.serializer.serialize();

    const after = makeTerminal();
    await write(after.term, serialized);
    after.tracker.restoreSnapshot(snapshot);
    await write(after.term, `\r\n${cycle("pwd", "/tmp\r\n", 0)}${A}$ ${B}`);
    const lines = after.tracker.getCommands().map((c) => c.promptLine);
    expect(lines).toHaveLength(6);
    expect([...lines].sort((a, b) => a - b)).toEqual(lines);
    expect(after.tracker.getLastCommandOutput()).toBe("/tmp");
  });

  it("skips commands whose lines did not survive the replay", async () => {
    const before = makeTerminal();
    await write(before.term, HISTORY);
    const snapshot = before.tracker.exportSnapshot()!;
    // Only the last two logical lines are replayed (e.g. trimmed scrollback).
    const after = makeTerminal();
    await write(after.term, "last\r\n$ ");
    after.tracker.restoreSnapshot(snapshot);
    // Only the trailing prompt still maps onto a replayed line.
    expect(after.tracker.getCommands()).toHaveLength(1);
  });

  it("exports nothing when there are no marks, and restoring null is a no-op", async () => {
    const { term, tracker } = makeTerminal();
    await write(term, "$ ls\r\nfile\r\n$ ");
    expect(tracker.exportSnapshot()).toBeNull();
    tracker.restoreSnapshot(null);
    tracker.restoreSnapshot({ commands: [] });
    expect(tracker.hasMarks()).toBe(false);
  });

  it("a failing restore never throws but leaves a Log Viewer trace (#4520)", async () => {
    const { term, tracker } = makeTerminal();
    await write(term, "$ ");
    const entries: LogEntry[] = [];
    const unsubscribe = onFrontendLog((e) => entries.push(e));
    const malformed = { commands: [null] } as unknown as CommandMarksSnapshot;
    expect(() => tracker.restoreSnapshot(malformed)).not.toThrow();
    unsubscribe();
    expect(tracker.hasMarks()).toBe(false);
    const warn = entries.find((e) => e.level === "WARN");
    expect(warn?.message).toMatch(/^Failed to restore command marks: /);
  });

  it("exports nothing while the alternate buffer is active", async () => {
    const { term, tracker } = makeTerminal();
    await write(term, cycle("vim", "", 0));
    await write(term, `${ESC}[?1049h`);
    expect(tracker.exportSnapshot()).toBeNull();
  });

  it("reset() forgets every mark; replaying the raw stream rebuilds them without duplicates", async () => {
    const { term, tracker } = makeTerminal();
    await write(term, HISTORY);
    const original = describeCommands(term, tracker);
    const originalLines = tracker.getCommands().map((c) => c.promptLine);

    // xterm.reset() does NOT dispose markers of the old buffer: without a
    // tracker reset the stale records would survive next to the rebuilt ones.
    tracker.reset();
    term.reset();
    expect(tracker.hasMarks()).toBe(false);
    await write(term, HISTORY);

    expect(describeCommands(term, tracker)).toEqual(original);
    expect(tracker.getCommands().map((c) => c.promptLine)).toEqual(originalLines);
  });

  it("stays usable after reset() (unlike dispose())", async () => {
    const { term, tracker } = makeTerminal();
    await write(term, cycle("a", "1\r\n", 0));
    tracker.reset();
    await write(term, cycle("b", "2\r\n", 3));
    expect(tracker.getCommands().map((c) => c.exitCode)).toEqual([3]);
  });

  it("a shell RIS (ESC c) routed to reset() clears the marks (genuine clear)", async () => {
    const { term, tracker } = makeTerminal();
    term.parser.registerEscHandler({ final: "c" }, () => {
      tracker.reset();
      return false;
    });
    await write(term, HISTORY);
    await write(term, `${ESC}c`);
    expect(tracker.hasMarks()).toBe(false);
    // xterm's own reset still ran (buffer cleared).
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("");
  });
});

describe("command-mark tracker registry", () => {
  it("registers, resolves and unregisters per tab", () => {
    const fake = {} as CommandMarkTracker;
    const unregister = registerCommandMarkTracker("tab-1", fake);
    expect(getCommandMarkTracker("tab-1")).toBe(fake);
    unregister();
    expect(getCommandMarkTracker("tab-1")).toBeUndefined();
  });

  it("a stale unregister does not remove a newer tracker for the same tab", () => {
    const first = {} as CommandMarkTracker;
    const second = {} as CommandMarkTracker;
    const unregisterFirst = registerCommandMarkTracker("tab-2", first);
    const unregisterSecond = registerCommandMarkTracker("tab-2", second);
    unregisterFirst();
    expect(getCommandMarkTracker("tab-2")).toBe(second);
    unregisterSecond();
  });

  it("lists the four command-mark actions", () => {
    expect([...COMMAND_MARK_ACTIONS].sort()).toEqual([
      "copy-last-command-output",
      "jump-next-prompt",
      "jump-prev-prompt",
      "select-last-command-output",
    ]);
  });
});

describe("commandMarkRows (#6321)", () => {
  const at = (line: number, col = 0) => ({ marker: { line, isDisposed: false }, col });

  it("covers the prompt through the command's last row", () => {
    expect(commandMarkRows({ prompt: { line: 4 }, input: at(5, 8), output: at(6) })).toBe(2);
    // A command that wraps too: its output starts mid-row only when no newline.
    expect(commandMarkRows({ prompt: { line: 4 }, input: at(5, 8), output: at(7, 3) })).toBe(4);
  });

  it("falls back to the input row without an output mark, and to one row", () => {
    expect(commandMarkRows({ prompt: { line: 4 }, input: at(5, 8) })).toBe(2);
    expect(commandMarkRows({ prompt: { line: 4 } })).toBe(1);
    expect(commandMarkRows({ prompt: { line: 4 }, output: at(4, 0) })).toBe(1);
  });

  it("ignores disposed anchors", () => {
    const gone = { marker: { line: -1, isDisposed: true }, col: 0 };
    expect(commandMarkRows({ prompt: { line: 4 }, input: gone, output: gone })).toBe(1);
  });
});

describe("NO_COMMAND_MARKS_REASON (#10102)", () => {
  it("says command marks, not prompt marks", () => {
    expect(NO_COMMAND_MARKS_REASON).toMatch(/^This shell sends no command marks\./);
    expect(NO_COMMAND_MARKS_REASON).not.toMatch(/prompt marks/);
  });

  it("names both fixes: the connection's shell hook, and the default for new sessions", () => {
    expect(NO_COMMAND_MARKS_REASON).toMatch(/shell hook for this connection/);
    expect(NO_COMMAND_MARKS_REASON).toMatch(/for new sessions in Settings ▸ Terminal\.$/);
  });
});
