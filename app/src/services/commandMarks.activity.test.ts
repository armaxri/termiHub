/**
 * What the shell is doing, as its OSC 133 marks tell it (#6751): the close
 * confirm skips an idle prompt and names a running program, and must never
 * read a shell that does not report running commands as idle. Exercised
 * against the real xterm.js parser and buffer (jsdom).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Terminal as XTerm } from "@xterm/xterm";
import { CommandMarkTracker, OSC_133, commandProgramName } from "./commandMarks";

const ESC = "\x1b";
const BEL = "\x07";
const A = `${ESC}]133;A${BEL}`;
const B = `${ESC}]133;B${BEL}`;
const C = `${ESC}]133;C${BEL}`;
const D = (code: number) => `${ESC}]133;D;${code}${BEL}`;

function write(term: XTerm, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, () => resolve()));
}

describe("commandProgramName", () => {
  it("names the first word of the command line", () => {
    expect(commandProgramName("make -j8")).toBe("make");
    expect(commandProgramName("  vim notes.txt  ")).toBe("vim");
  });

  it("skips assignments, launchers and their options", () => {
    expect(commandProgramName("CC=clang make all")).toBe("make");
    expect(commandProgramName("sudo -E apt upgrade")).toBe("apt");
    expect(commandProgramName("time nice cargo build")).toBe("cargo");
  });

  it("drops the directory of a path", () => {
    expect(commandProgramName("./scripts/build.sh --release")).toBe("build.sh");
    expect(commandProgramName("C:\\tools\\ninja.exe")).toBe("ninja.exe");
  });

  it("returns null when the line names no program", () => {
    expect(commandProgramName("")).toBeNull();
    expect(commandProgramName("   ")).toBeNull();
    expect(commandProgramName("FOO=1")).toBeNull();
  });

  it("shortens a very long name", () => {
    const name = commandProgramName("x".repeat(80));
    expect(name).toHaveLength(40);
    expect(name?.endsWith("…")).toBe(true);
  });
});

describe("CommandMarkTracker.commandActivity", () => {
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

  it("is unknown for a shell that emits no OSC 133", async () => {
    await write(term, "$ make\r\nbuilding…\r\n");
    expect(tracker.commandActivity()).toEqual({ state: "unknown" });
  });

  it("is unknown at a first prompt, before the shell showed it reports commands", async () => {
    await write(term, `${A}$ ${B}`);
    expect(tracker.commandActivity()).toEqual({ state: "unknown" });
  });

  it("stays unknown for a shell that marks prompts but never a command start (cmd)", async () => {
    await write(term, `${A}C:\\> ${B}dir\r\n file\r\n${A}C:\\> ${B}`);
    expect(tracker.commandActivity()).toEqual({ state: "unknown" });
  });

  it("is running, with the program's name, between C and D", async () => {
    await write(term, `${A}$ ${B}make -j8\r\n${C}compiling\r\n`);
    expect(tracker.commandActivity()).toEqual({ state: "running", command: "make" });
  });

  it("is idle once the command finished and the prompt is back", async () => {
    await write(term, `${A}$ ${B}ls\r\n${C}file\r\n${D(0)}${A}$ ${B}`);
    expect(tracker.commandActivity()).toEqual({ state: "idle" });
  });

  it("keeps running while a full-screen program owns the alternate buffer", async () => {
    await write(term, `${A}$ ${B}vim notes\r\n${C}${ESC}[?1049h`);
    // A mark from inside the full-screen app (tmux, a nested shell) is not ours.
    await write(term, `${D(0)}${A}`);
    expect(tracker.commandActivity()).toEqual({ state: "running", command: "vim" });
  });

  it("keeps running when the command's prompt line scrolled out of the scrollback", async () => {
    const small = new XTerm({ cols: 20, rows: 5, scrollback: 5, allowProposedApi: true });
    const smallHost = document.createElement("div");
    document.body.appendChild(smallHost);
    small.open(smallHost);
    const t = new CommandMarkTracker(small);
    small.parser.registerOscHandler(OSC_133, t.handleOsc);
    await write(small, `${A}$ ${B}make\r\n${C}`);
    await write(small, Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\r\n"));
    expect(t.getCommands()).toEqual([]);
    expect(t.commandActivity()).toEqual({ state: "running", command: "make" });
    t.dispose();
    small.dispose();
    smallHost.remove();
  });

  it("names no program when the shell did not mark where the input starts", async () => {
    // bash 3 emits C from a DEBUG trap but no B.
    await write(term, `${A}$ make\r\n${C}`);
    expect(tracker.commandActivity()).toEqual({ state: "running", command: null });
  });

  it("forgets the activity when the session ends or the terminal resets", async () => {
    await write(term, `${A}$ ${B}ls\r\n${C}${D(0)}${A}$ ${B}`);
    expect(tracker.commandActivity().state).toBe("idle");
    tracker.endSession();
    expect(tracker.commandActivity()).toEqual({ state: "unknown" });

    await write(term, `${C}${D(0)}${A}`);
    expect(tracker.commandActivity().state).toBe("idle");
    tracker.reset();
    expect(tracker.commandActivity()).toEqual({ state: "unknown" });
  });
});

describe("CommandMarkTracker.shellEndState (#6992)", () => {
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

  it("is null for a shell that reports no finished command", async () => {
    await write(term, "$ grep foo bar\r\n");
    expect(tracker.shellEndState()).toBeNull();
    await write(term, `${A}$ ${B}`);
    expect(tracker.shellEndState()).toBeNull();
  });

  it("is the last status at an idle prompt (Ctrl+D after Ctrl+C on a command)", async () => {
    await write(term, `${A}$ ${B}sleep 100\r\n${C}^C\r\n${D(130)}${A}$ ${B}`);
    expect(tracker.shellEndState()).toEqual({ lastStatus: 130, pending: null });
  });

  it("names the typed `exit` the shell accepted after a failed grep", async () => {
    await write(term, `${A}$ ${B}grep foo bar\r\n${C}${D(1)}${A}$ ${B}exit\r\n${C}`);
    expect(tracker.shellEndState()).toEqual({ lastStatus: 1, pending: { line: "exit" } });
  });

  it("keeps the argument of a typed `exit 3`", async () => {
    await write(term, `${A}$ ${B}true\r\n${C}${D(0)}${A}$ ${B}exit 3\r\n${C}`);
    expect(tracker.shellEndState()).toEqual({ lastStatus: 0, pending: { line: "exit 3" } });
  });

  it("has no typed line when the shell did not mark where the input starts", async () => {
    await write(term, `${A}$ false\r\n${C}${D(1)}${A}$ exit\r\n${C}`);
    expect(tracker.shellEndState()).toEqual({ lastStatus: 1, pending: { line: null } });
  });

  it("forgets the status on a D without one, at session end and on reset", async () => {
    await write(term, `${A}$ ${B}false\r\n${C}${D(1)}${A}$ ${B}`);
    expect(tracker.shellEndState()?.lastStatus).toBe(1);
    await write(term, `${ESC}]133;D${BEL}`);
    expect(tracker.shellEndState()).toBeNull();

    await write(term, `${D(2)}`);
    expect(tracker.shellEndState()?.lastStatus).toBe(2);
    tracker.endSession();
    expect(tracker.shellEndState()).toBeNull();

    await write(term, `${D(2)}`);
    tracker.reset();
    expect(tracker.shellEndState()).toBeNull();
  });
});
