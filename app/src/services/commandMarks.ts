/**
 * OSC 133 semantic-prompt ("command mark") tracking for a terminal (#3415).
 *
 * Shells with termiHub's shell integration (and shells/prompts that support it
 * natively, e.g. fish 4+, starship, VS Code's integration scripts) bracket every
 * prompt and command with FinalTerm / OSC 133 marks:
 *
 * | Mark          | Meaning                                  |
 * | ------------- | ---------------------------------------- |
 * | `133;A`       | prompt starts                            |
 * | `133;B`       | prompt ends — the user's input starts    |
 * | `133;C`       | command line accepted — output starts    |
 * | `133;D[;n]`   | command finished with exit code `n`      |
 *
 * {@link CommandMarkTracker} turns that stream into a list of commands whose
 * positions are held by xterm **markers**, so they move with the buffer and are
 * disposed by xterm itself when scrollback trimming drops their line (records
 * whose prompt marker is gone are pruned). The tracker is deliberately
 * forgiving: any mark may be missing, duplicated or out of order (fish 4 plus
 * an injected hook, a shell without `C`, an empty Enter, Ctrl+C at the prompt)
 * and it never throws — the worst case is a command without an exit-status
 * decoration. When the shell emits no OSC 133 at all the tracker stays empty
 * and every action is a no-op, so terminal behaviour is unchanged.
 */
import type { IDecoration, IDisposable, IMarker, Terminal } from "@xterm/xterm";
import { errorMessage } from "@/utils/errorMessage";
import { formatElapsed } from "@/utils/formatters";
import { frontendWarn } from "@/utils/frontendLog";
import { clock } from "@/utils/clock";
import { attachTerminalHoverTip, hideTerminalHoverTip } from "./terminalHoverTip";
import { openCommandMarkMenu } from "./commandMarkMenu";

/** The OSC identifier xterm hands the payload for. */
export const OSC_133 = 133;

/** Kinds of OSC 133 marks the tracker acts on. */
export type Osc133Kind = "A" | "B" | "C" | "D";

/** A parsed OSC 133 sequence. */
export interface Osc133Event {
  kind: Osc133Kind;
  /** Exit code carried by a `D` mark; `undefined` when absent or malformed. */
  exitCode?: number;
}

/**
 * Parse the payload of an OSC 133 sequence (everything after `133;`).
 *
 * Accepts the bare marks (`A`, `B`, `C`, `D`), a `D` with an exit code
 * (`D;0`, `D;130`) and the key=value options newer emitters append
 * (`A;click_events=1`, `C;cmdline_url=…`, `D;0;aid=…`). Returns `null` for any
 * other kind (`P` properties, `L`, unknown/empty payloads), which callers
 * simply ignore.
 */
export function parseOsc133(data: string): Osc133Event | null {
  const parts = data.split(";");
  const kind = parts[0];
  if (kind !== "A" && kind !== "B" && kind !== "C" && kind !== "D") return null;
  if (kind !== "D") return { kind };
  const raw = parts[1]?.trim();
  if (raw !== undefined && /^-?\d+$/.test(raw)) {
    return { kind, exitCode: Number.parseInt(raw, 10) };
  }
  return { kind };
}

/** Lifecycle of a tracked command. */
export type CommandState = "prompt" | "input" | "running" | "finished";

/** A position in the buffer anchored by an xterm marker. */
interface AnchoredPosition {
  marker: IMarker;
  col: number;
}

/** One prompt / command tracked from OSC 133 marks. */
interface CommandRecord {
  /** Line of the prompt (`A`), or where the first mark of this command landed. */
  prompt: IMarker;
  /** Where the user's input starts (`B`). */
  input?: AnchoredPosition;
  /** Where the command's output starts (`C`). */
  output?: AnchoredPosition;
  /** Where the command finished (`D`) — the output ends just before it. */
  end?: AnchoredPosition;
  /** Exit code from `D`; `undefined` when unknown. */
  exitCode?: number;
  /** Clock time the output started (`C`), for the run time in the tooltip (#5854). */
  startedAt?: number;
  /** How long the command ran (`C` to `D`), in ms; `undefined` when unknown. */
  durationMs?: number;
  state: CommandState;
  /** Success/failure gutter decoration, when rendered. */
  decoration?: IDecoration;
}

/**
 * A buffer position recorded in a {@link CommandMarksSnapshot}, independent of
 * the terminal width: `line` counts *logical* lines (soft-wrapped rows joined)
 * back from the cursor's logical line, `offset` is the cell offset into that
 * logical line. Replaying a serialized scrollback at a different width reflows
 * the rows, but the logical lines — and so these positions — survive.
 */
export interface SnapshotPosition {
  line: number;
  offset: number;
}

/** One command in a {@link CommandMarksSnapshot}. */
export interface SnapshotCommand {
  prompt: SnapshotPosition;
  input?: SnapshotPosition;
  output?: SnapshotPosition;
  end?: SnapshotPosition;
  /** Exit code of a finished command; `undefined` when unknown or unfinished. */
  exitCode?: number;
  /** Run time of a finished command in ms, when it was measured (#5854). */
  durationMs?: number;
}

/**
 * The tracked commands of a terminal, captured next to a `SerializeAddon`
 * scrollback snapshot (which cannot carry OSC 133) so the marks can be rebuilt
 * after the snapshot is replayed into a fresh xterm (#3420).
 */
export interface CommandMarksSnapshot {
  commands: SnapshotCommand[];
}

/** A read-only view of a tracked command, for tests and diagnostics. */
export interface CommandSummary {
  promptLine: number;
  state: CommandState;
  exitCode?: number;
  /** `[startLine, endLine]` of the command's output, or `null` when none. */
  outputLines: [number, number] | null;
}

/**
 * A finished command the user can act on (#9862): its mark's menu and the
 * terminal menu copy or select its output. A handle the tracker hands out; it
 * goes stale once the command scrolls out or the terminal is reset, and the
 * tracker's actions then do nothing.
 */
export interface MarkedCommand {
  /** Exit code from `D`; `undefined` when unknown. */
  readonly exitCode?: number;
  /** How long the command ran, in ms; `undefined` when unknown. */
  readonly durationMs?: number;
}

/** An inclusive buffer range: `(startCol, startLine)` to `(endCol, endLine)`, endCol exclusive. */
export interface BufferRange {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

/**
 * The subset of the xterm `Terminal` API the tracker uses — narrow so tests can
 * pass either a real xterm or a small fake.
 */
export type CommandMarkTerminal = Pick<
  Terminal,
  | "registerMarker"
  | "registerDecoration"
  | "buffer"
  | "cols"
  | "scrollToLine"
  | "scrollToBottom"
  | "select"
>;

/**
 * How many rows a command's gutter mark spans (#6321): from the prompt row
 * through the last row of the typed command, so a prompt that wraps (pwsh's
 * long path prompt puts the command on its second row) is marked beside the
 * command too, not only beside the path. The command ends where its output
 * starts (`C`); `C` at column 0 means the command's last row is the one above.
 * Without `C` the input start (`B`) is the last row known. Always at least 1.
 */
export function commandMarkRows(record: {
  prompt: Pick<IMarker, "line">;
  input?: { marker: Pick<IMarker, "line" | "isDisposed">; col: number };
  output?: { marker: Pick<IMarker, "line" | "isDisposed">; col: number };
}): number {
  const promptLine = record.prompt.line;
  let lastLine = promptLine;
  const output = record.output && !record.output.marker.isDisposed ? record.output : undefined;
  const input = record.input && !record.input.marker.isDisposed ? record.input : undefined;
  if (output) {
    lastLine = output.col === 0 ? output.marker.line - 1 : output.marker.line;
  } else if (input) {
    lastLine = input.marker.line;
  }
  return Math.max(1, lastLine - promptLine + 1);
}

/** CSS class names used for decorations (styled in Terminal.css). */
const COMMAND_MARK_CLASS = "terminal-command-mark";
const COMMAND_MARK_SUCCESS_CLASS = "terminal-command-mark--success";
const COMMAND_MARK_FAILURE_CLASS = "terminal-command-mark--failure";
const PROMPT_FLASH_CLASS = "terminal-prompt-flash";

/** How long the jump-to-prompt highlight stays visible. */
export const PROMPT_FLASH_MS = 800;

/**
 * Most commands a tracker keeps. Records normally die with their prompt line
 * when it is trimmed out of the scrollback; this cap bounds the bookkeeping
 * even when that never happens (#4354). The oldest records are dropped first.
 */
export const DEFAULT_MAX_COMMAND_RECORDS = 10_000;

/** Options for {@link CommandMarkTracker}. */
export interface CommandMarkTrackerOptions {
  /** Whether the success/failure gutter decoration is rendered (default true). */
  decorations?: boolean;
  /** Most records kept before the oldest are disposed (default {@link DEFAULT_MAX_COMMAND_RECORDS}). */
  maxRecords?: number;
  /** Clock for command run times, in ms (default `Date.now`); a seam for tests. */
  now?: () => number;
}

/**
 * A command's run time for the mark's tooltip (#5854): `"240ms"` under a
 * second, `"2.3s"` under ten seconds, then {@link formatElapsed} (`"5m 03s"`).
 */
export function formatCommandDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 10_000) return `${(Math.floor(ms / 100) / 10).toFixed(1)}s`;
  return formatElapsed(Math.floor(ms / 1000));
}

/**
 * The hover text and accessible name of a command mark (#5563, #5854): the
 * outcome, the exit code and, when it was measured, how long the command ran.
 */
export function commandMarkLabel(exitCode: number, durationMs?: number): string {
  const outcome = exitCode === 0 ? "Command succeeded" : "Command failed";
  const parts = [outcome, `exit code ${exitCode}`];
  if (durationMs !== undefined && Number.isFinite(durationMs)) {
    parts.push(`took ${formatCommandDuration(durationMs)}`);
  }
  return parts.join(" · ");
}

/**
 * What the shell is doing right now, as its OSC 133 marks tell it (#6751).
 *
 * - `running`: a command was accepted (`C`) and has not finished (`D`) or been
 *   followed by a new prompt. `command` is its first word when the shell
 *   marked where the typed line starts (`B`), else `null`.
 * - `idle`: the shell sits at its prompt.
 * - `unknown`: the shell has not shown that it reports running commands: no
 *   `C` mark seen in this session yet (no shell integration, cmd, a fresh shell
 *   before its first command). Callers must treat it like `running`.
 */
export type CommandActivity =
  | { state: "running"; command: string | null }
  | { state: "idle" }
  | { state: "unknown" };

/**
 * What the OSC 133 marks said when the shell process ended (#6992).
 *
 * - `lastStatus`: the status of the last command the shell reported finished
 *   (`D;<code>`). bash, zsh and fish exit with it on a bare `exit` or Ctrl+D.
 * - `pending`: the command line the shell accepted (`C`) and never reported
 *   finished, `null` when the shell sat at its prompt. `line` is the typed text,
 *   `null` when the shell did not mark where the input starts (`B`).
 */
export interface ShellEndState {
  lastStatus: number;
  pending: { line: string | null } | null;
}

/** Words that run the next word as the command: `sudo make` names `make`. */
const COMMAND_PREFIXES = new Set([
  "sudo",
  "doas",
  "time",
  "nohup",
  "exec",
  "env",
  "nice",
  "command",
]);

/** Longest program name {@link commandProgramName} returns. */
const MAX_PROGRAM_NAME = 40;

/**
 * The program a typed command line runs (#6751): the first word that is not a
 * `VAR=value` assignment, a launcher such as `sudo`/`time`, or an option of one,
 * without its directory. `null` when the line names none.
 */
export function commandProgramName(line: string): string | null {
  for (const word of line.trim().split(/\s+/)) {
    if (word === "" || word.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    if (COMMAND_PREFIXES.has(word)) continue;
    const name =
      word
        .replace(/^["']|["']$/g, "")
        .split(/[\\/]/)
        .pop() ?? "";
    if (name === "") return null;
    return name.length > MAX_PROGRAM_NAME ? `${name.slice(0, MAX_PROGRAM_NAME - 1)}…` : name;
  }
  return null;
}

/** Tracks OSC 133 command marks for one terminal. See the module docs. */
export class CommandMarkTracker implements IDisposable {
  private readonly term: CommandMarkTerminal;
  private records: CommandRecord[] = [];
  private decorationsEnabled: boolean;
  private readonly maxRecords: number;
  private readonly now: () => number;
  /** Prompt last jumped to, and the viewport position that jump produced. */
  private nav: { marker: IMarker; viewportY: number } | null = null;
  private flash: { decoration: IDecoration; timer: ReturnType<typeof setTimeout> } | null = null;
  private disposed = false;
  /**
   * The shell's live activity (#6751), kept apart from `records`: a command
   * whose prompt line was trimmed out of the scrollback (a long build) is
   * pruned there but still runs. `null` until this session's shell sent a `C`.
   */
  private activity: { running: boolean; command: string | null; line: string | null } | null = null;
  /** The status of the last `D` mark in this session (#6992), `null` before the first. */
  private lastStatus: number | null = null;

  constructor(term: CommandMarkTerminal, options: CommandMarkTrackerOptions = {}) {
    this.term = term;
    this.decorationsEnabled = options.decorations ?? true;
    this.maxRecords = Math.max(1, Math.floor(options.maxRecords ?? DEFAULT_MAX_COMMAND_RECORDS));
    this.now = options.now ?? clock.now;
  }

  /**
   * OSC 133 handler — register with `xterm.parser.registerOscHandler(133, …)`.
   * Always returns `true` (the sequence is consumed; xterm has no default
   * handling for it). Never throws.
   */
  readonly handleOsc = (data: string): boolean => {
    try {
      const event = parseOsc133(data);
      if (event) this.apply(event);
    } catch {
      // Hot path (every OSC 133 sequence in the output stream): a malformed
      // mark is dropped silently so it can neither break output nor flood the
      // Log Viewer (#4520).
    }
    return true;
  };

  /**
   * What the shell is doing now (#6751). `unknown` until the shell has sent a
   * `C` mark in this session, so a shell that never reports running commands
   * (no integration, cmd) never reads as idle.
   */
  commandActivity(): CommandActivity {
    if (this.disposed || !this.activity) return { state: "unknown" };
    return this.activity.running
      ? { state: "running", command: this.activity.command }
      : { state: "idle" };
  }

  /**
   * Forget the live activity when the session ends (#6751): a restarted shell
   * must prove again that it reports running commands. Records stay, so the
   * marks in the scrollback keep working.
   */
  endSession(): void {
    this.activity = null;
    this.lastStatus = null;
  }

  /**
   * How the shell stood when its process ended (#6992), read before
   * {@link endSession}. `null` when the shell reported no finished command in
   * this session (no shell integration, cmd, or no `D` mark yet), so a caller
   * cannot tell a deliberate exit from a failure.
   */
  shellEndState(): ShellEndState | null {
    if (this.disposed || this.lastStatus === null) return null;
    return {
      lastStatus: this.lastStatus,
      pending: this.activity?.running ? { line: this.activity.line } : null,
    };
  }

  /** Whether any prompt has been marked (i.e. the shell emits OSC 133). */
  hasMarks(): boolean {
    this.prune();
    return this.records.length > 0;
  }

  /** Snapshot of the tracked commands, oldest first. */
  getCommands(): CommandSummary[] {
    this.prune();
    return this.records.map((r) => {
      const range = this.outputRange(r);
      return {
        promptLine: r.prompt.line,
        state: r.state,
        exitCode: r.exitCode,
        outputLines: range ? [range.startLine, range.endLine] : null,
      };
    });
  }

  /** Turn the success/failure gutter decoration on or off (applies retroactively). */
  setDecorationsEnabled(enabled: boolean): void {
    if (this.decorationsEnabled === enabled) return;
    this.decorationsEnabled = enabled;
    for (const record of this.records) {
      if (enabled) this.decorate(record);
      else this.undecorate(record);
    }
  }

  /**
   * Scroll to the prompt above the current reference point (the prompt last
   * jumped to, else the top of a scrolled-up viewport, else the active prompt)
   * and briefly highlight it. Returns `false` when there is no earlier prompt.
   */
  jumpToPreviousPrompt(): boolean {
    this.prune();
    const prompts = this.promptMarkers();
    if (prompts.length === 0) return false;
    const buffer = this.term.buffer.active;
    let reference: number;
    if (this.navIsCurrent()) {
      reference = this.nav!.marker.line;
    } else if (buffer.viewportY < buffer.baseY) {
      reference = buffer.viewportY;
    } else {
      // Pinned to the bottom: when idle at a prompt, "previous" means the one
      // before it; while a command runs, its own prompt is the first stop.
      const last = this.records[this.records.length - 1];
      const idle = last.state === "prompt" || last.state === "input";
      reference = idle ? last.prompt.line : Number.POSITIVE_INFINITY;
    }
    let target: IMarker | undefined;
    for (const marker of prompts) {
      if (marker.line < reference) target = marker;
      else break;
    }
    if (!target) return false;
    this.scrollToPrompt(target);
    return true;
  }

  /**
   * Scroll to the prompt below the current reference point and highlight it;
   * past the last prompt, scroll to the bottom. Returns `false` when already at
   * the bottom with nothing to navigate to.
   */
  jumpToNextPrompt(): boolean {
    this.prune();
    const prompts = this.promptMarkers();
    if (prompts.length === 0) return false;
    const buffer = this.term.buffer.active;
    let reference: number;
    if (this.navIsCurrent()) {
      reference = this.nav!.marker.line;
    } else if (buffer.viewportY < buffer.baseY) {
      reference = buffer.viewportY;
    } else {
      return false;
    }
    const target = prompts.find((marker) => marker.line > reference);
    if (target) {
      this.scrollToPrompt(target);
    } else {
      this.nav = null;
      this.term.scrollToBottom();
    }
    return true;
  }

  /** Whether a command ran before `command` (#10231): a mark menu's Previous. */
  hasCommandBefore(command: MarkedCommand): boolean {
    return this.commandNextTo(command, "previous") !== null;
  }

  /** Whether a command ran after `command` (#10231): a mark menu's Next. */
  hasCommandAfter(command: MarkedCommand): boolean {
    return this.commandNextTo(command, "next") !== null;
  }

  /**
   * Scroll to the command before or after `command` and briefly highlight its
   * prompt, as the keys do (#10231); the keys then walk on from there. Only
   * prompts that ran a command count: not an empty Enter, not the idle prompt.
   * Returns `false` when there is none, or `command` went stale.
   */
  jumpFromCommand(command: MarkedCommand, direction: "previous" | "next"): boolean {
    const target = this.commandNextTo(command, direction);
    if (!target) return false;
    this.scrollToPrompt(target.prompt);
    return true;
  }

  /**
   * Buffer range of the most recent finished command's output, or `null` when
   * no command with output has finished (or its output scrolled out).
   */
  lastCommandOutputRange(): BufferRange | null {
    const last = this.lastCommand();
    return last ? this.commandOutputRange(last) : null;
  }

  /** Select the last command's output in the terminal. Returns `false` when there is none. */
  selectLastCommandOutput(): boolean {
    const last = this.lastCommand();
    return last ? this.selectCommandOutput(last) : false;
  }

  /**
   * Text of the last command's output (soft-wrapped rows rejoined, trailing
   * whitespace trimmed per line), or `null` when there is none.
   */
  getLastCommandOutput(): string | null {
    const last = this.lastCommand();
    return last ? this.getCommandOutput(last) : null;
  }

  /**
   * The most recent finished command whose output the shell marked, also one
   * that printed nothing; `null` when none has finished (#9862).
   */
  lastCommand(): MarkedCommand | null {
    this.prune();
    for (let i = this.records.length - 1; i >= 0; i--) {
      const record = this.records[i];
      if (record.state === "finished" && record.output && record.end) return record;
    }
    return null;
  }

  /**
   * The finished command whose rows, from its prompt to where it finished,
   * hold buffer line `line`; `null` when the line belongs to none (#9862).
   */
  commandAtLine(line: number): MarkedCommand | null {
    this.prune();
    for (let i = this.records.length - 1; i >= 0; i--) {
      const record = this.records[i];
      if (record.prompt.line > line) continue;
      if (record.state !== "finished") return null;
      const end = record.end && !record.end.marker.isDisposed ? record.end : undefined;
      if (end && line > (end.col === 0 ? end.marker.line - 1 : end.marker.line)) return null;
      return record;
    }
    return null;
  }

  /** Buffer range of a command's output, or `null` when it has none or went stale. */
  commandOutputRange(command: MarkedCommand): BufferRange | null {
    const record = this.live(command);
    return record ? this.outputRange(record) : null;
  }

  /** Text of a command's output, or `null` when it printed nothing or went stale (#9862). */
  getCommandOutput(command: MarkedCommand): string | null {
    const range = this.commandOutputRange(command);
    return range ? this.readRange(range) : null;
  }

  /** Select a command's output in the terminal. Returns `false` when there is none (#9862). */
  selectCommandOutput(command: MarkedCommand): boolean {
    const range = this.commandOutputRange(command);
    if (!range) return false;
    const { startLine, startCol, endLine, endCol } = range;
    const length = (endLine - startLine) * this.term.cols + (endCol - startCol);
    if (length <= 0) return false;
    this.term.select(startCol, startLine, length);
    this.term.scrollToLine(startLine);
    return true;
  }

  /**
   * The command line the user typed (from `B` to `C`, wrapped rows rejoined),
   * or `null` when the shell did not mark it or the command went stale (#9862).
   */
  getCommandLine(command: MarkedCommand): string | null {
    const record = this.live(command);
    if (!record?.input || record.input.marker.isDisposed) return null;
    const startLine = record.input.marker.line;
    const startCol = record.input.col;
    const output = record.output && !record.output.marker.isDisposed ? record.output : undefined;
    let endLine = startLine;
    let endCol = this.term.cols;
    if (output) {
      endLine = output.col === 0 ? output.marker.line - 1 : output.marker.line;
      endCol = output.col === 0 ? this.term.cols : output.col;
    }
    if (endLine < startLine) return null;
    const text = this.readRange({ startLine, startCol, endLine, endCol }).trim();
    return text === "" ? null : text;
  }

  /**
   * Forget every tracked command (disposing its markers and decorations) while
   * staying usable. Call it whenever the terminal is reset: `xterm.reset()` and
   * a shell's RIS (`ESC c`) swap in a fresh buffer but do NOT dispose markers on
   * the old one, so without this the stale records would linger — and a replay
   * of the same output afterwards would duplicate every mark (#3420).
   */
  reset(): void {
    if (this.disposed) return;
    this.clearFlash();
    for (const record of this.records) this.disposeRecord(record);
    this.records = [];
    this.nav = null;
    this.activity = null;
    this.lastStatus = null;
  }

  /**
   * Capture the tracked commands relative to the cursor, for replay alongside a
   * serialized scrollback snapshot. Returns `null` when there is nothing to
   * capture, or when the alternate buffer is active (the snapshot then ends on
   * the full-screen app, not on the normal buffer's cursor).
   */
  exportSnapshot(): CommandMarksSnapshot | null {
    if (this.disposed) return null;
    this.prune();
    if (this.records.length === 0) return null;
    const buffer = this.term.buffer.active;
    if (buffer.type === "alternate") return null;
    const layout = this.logicalLayout();
    const commands: SnapshotCommand[] = [];
    for (const record of this.records) {
      const prompt = this.toSnapshotPosition(layout, record.prompt.line, 0);
      if (!prompt) continue;
      const command: SnapshotCommand = { prompt };
      const input = this.anchorToSnapshot(layout, record.input);
      const output = this.anchorToSnapshot(layout, record.output);
      const end = this.anchorToSnapshot(layout, record.end);
      if (input) command.input = input;
      if (output) command.output = output;
      if (end) command.end = end;
      if (record.state === "finished" && record.exitCode !== undefined) {
        command.exitCode = record.exitCode;
        if (record.durationMs !== undefined) command.durationMs = record.durationMs;
      }
      commands.push(command);
    }
    return commands.length > 0 ? { commands } : null;
  }

  /**
   * Rebuild the commands of a {@link CommandMarksSnapshot} after its scrollback
   * was replayed into this terminal. Call it once the replay has been parsed
   * (the `xterm.write` callback) and before any live output is written, so the
   * cursor still sits where the snapshot left it. Every restored command is
   * closed — the shell that produced it is gone, so a live `D` must never be
   * attributed to it. Commands whose line did not survive the replay (trimmed
   * scrollback) are skipped; restored commands are ordered before any already
   * tracked. Never throws.
   */
  restoreSnapshot(snapshot: CommandMarksSnapshot | null | undefined): void {
    if (this.disposed || !snapshot || snapshot.commands.length === 0) return;
    try {
      if (this.term.buffer.active.type === "alternate") return;
      const layout = this.logicalLayout();
      const restored: CommandRecord[] = [];
      for (const command of snapshot.commands) {
        const prompt = this.fromSnapshotPosition(layout, command.prompt);
        if (!prompt) continue;
        const record: CommandRecord = { prompt: prompt.marker, state: "finished" };
        record.input = this.fromSnapshotPosition(layout, command.input);
        record.output = this.fromSnapshotPosition(layout, command.output);
        record.end = this.fromSnapshotPosition(layout, command.end);
        // Output range needs both ends; an exit code is only meaningful with a
        // command that actually ran (had output start and end marks).
        if (command.exitCode !== undefined && record.output && record.end) {
          record.exitCode = command.exitCode;
          if (command.durationMs !== undefined) record.durationMs = command.durationMs;
        }
        restored.push(record);
      }
      this.records = [...restored, ...this.records];
      for (const record of restored) this.decorate(record);
      this.enforceCap();
    } catch (err) {
      // Best effort, once per restore: it must never break the terminal, but a
      // lost set of marks should leave a trace (#4520).
      frontendWarn("command_marks", `Failed to restore command marks: ${errorMessage(err)}`);
    }
  }

  /** Dispose every marker and decoration the tracker owns. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearFlash();
    for (const record of this.records) this.disposeRecord(record);
    this.records = [];
    this.nav = null;
  }

  // ---------------------------------------------------------------------------
  // Mark handling
  // ---------------------------------------------------------------------------

  /** The record behind a handle, while it is still tracked and on screen. */
  private live(command: MarkedCommand): CommandRecord | null {
    if (this.disposed) return null;
    this.prune();
    const record = command as CommandRecord;
    return this.records.includes(record) && !record.prompt.isDisposed ? record : null;
  }

  private apply(event: Osc133Event): void {
    if (this.disposed) return;
    // Full-screen apps own the alternate buffer; marks there are meaningless
    // (and markers would be registered on the wrong buffer).
    if (this.term.buffer.active.type === "alternate") return;
    this.prune();
    this.trackActivity(event.kind);
    // A `D` without a status makes the last status unknown again.
    if (event.kind === "D") this.lastStatus = event.exitCode ?? null;
    switch (event.kind) {
      case "A":
        this.onPromptStart();
        break;
      case "B":
        this.onInputStart();
        break;
      case "C":
        this.onOutputStart();
        break;
      case "D":
        this.onCommandFinished(event.exitCode);
        break;
    }
  }

  /** Update the live activity before the mark changes the records (#6751). */
  private trackActivity(kind: Osc133Kind): void {
    if (kind === "C") {
      if (this.activity?.running) return;
      const current = this.current();
      const typed =
        current?.state === "input" && current.input ? this.inputText(current.input) : "";
      // The whole line only when the shell marked where it starts (`B`).
      const line = current?.state === "input" && current.input ? typed.trim() : null;
      this.activity = { running: true, command: commandProgramName(typed), line };
    } else if (this.activity) {
      // A, B and D all mean the shell is back at (or drawing) its prompt.
      this.activity = { running: false, command: null, line: null };
    }
  }

  private current(): CommandRecord | undefined {
    return this.records[this.records.length - 1];
  }

  private onPromptStart(): void {
    const current = this.current();
    const line = this.cursorLine();
    if (current) {
      // A repeated A on the same prompt line (a redraw, or a shell that emits
      // its own marks alongside an injected hook) is the same prompt.
      if (current.state === "prompt" && current.prompt.line === line) return;
      // A new prompt while a command is still "running" means its D was lost:
      // close it with an unknown exit status (no decoration).
      if (current.state === "running") this.finish(current, undefined);
    }
    this.startRecord();
  }

  private onInputStart(): void {
    let current = this.current();
    if (current?.state === "input") return;
    if (!current || current.state === "running" || current.state === "finished") {
      if (current?.state === "running") this.finish(current, undefined);
      current = this.startRecord();
    }
    if (!current) return;
    const position = this.anchorAtCursor();
    if (!position) return;
    current.input = position;
    current.state = "input";
  }

  private onOutputStart(): void {
    let current = this.current();
    if (current?.state === "running") return;
    if (!current || current.state === "finished") current = this.startRecord();
    if (!current) return;
    const position = this.anchorAtCursor();
    if (!position) return;
    current.output = position;
    current.startedAt = this.now();
    current.state = "running";
  }

  private onCommandFinished(exitCode: number | undefined): void {
    const current = this.current();
    // No command in flight (first prompt, empty Enter, duplicate D): ignore.
    if (!current || current.state === "prompt" || current.state === "finished") return;
    if (current.state === "input") {
      // The shell marked the input (B) but never the output (C). Fall back to
      // "output starts on the line after the input" — but only when a command
      // was actually typed; an empty Enter is not a command.
      if (!current.input || this.inputText(current.input).trim() === "") return;
      const fallback = this.anchorAtLine(current.input.marker.line + 1);
      if (!fallback) return;
      current.output = fallback;
    }
    this.finish(current, exitCode);
  }

  private finish(record: CommandRecord, exitCode: number | undefined): void {
    const end = this.anchorAtCursor();
    if (end) record.end = end;
    record.exitCode = exitCode;
    record.durationMs =
      record.startedAt !== undefined ? Math.max(0, this.now() - record.startedAt) : undefined;
    record.state = "finished";
    this.decorate(record);
  }

  /**
   * Opens a record for a new command. A mark on the same line as the current
   * record's prompt is the same prompt whatever that record's state (a shell
   * re-emitting A/C/D without printing a newline): the record is reset in
   * place instead, so repeats cannot pile up records, markers and decorations
   * on one line that is never trimmed (#4354).
   */
  private startRecord(): CommandRecord | undefined {
    const current = this.current();
    if (current && !current.prompt.isDisposed && current.prompt.line === this.cursorLine()) {
      this.resetRecord(current);
      return current;
    }
    const marker = this.term.registerMarker(0);
    if (!marker) return undefined;
    const record: CommandRecord = { prompt: marker, state: "prompt" };
    this.records.push(record);
    this.enforceCap();
    return record;
  }

  /** Returns a record to the fresh "prompt" state, keeping its prompt marker. */
  private resetRecord(record: CommandRecord): void {
    this.undecorate(record);
    record.input?.marker.dispose();
    record.output?.marker.dispose();
    record.end?.marker.dispose();
    record.input = undefined;
    record.output = undefined;
    record.end = undefined;
    record.exitCode = undefined;
    record.startedAt = undefined;
    record.durationMs = undefined;
    record.state = "prompt";
  }

  /** Drops (and disposes) the oldest records beyond {@link maxRecords}. */
  private enforceCap(): void {
    const excess = this.records.length - this.maxRecords;
    if (excess <= 0) return;
    const dropped = this.records.splice(0, excess);
    for (const record of dropped) this.disposeRecord(record);
  }

  // ---------------------------------------------------------------------------
  // Buffer helpers
  // ---------------------------------------------------------------------------

  private cursorLine(): number {
    const buffer = this.term.buffer.active;
    return buffer.baseY + buffer.cursorY;
  }

  private anchorAtCursor(): AnchoredPosition | undefined {
    const marker = this.term.registerMarker(0);
    if (!marker) return undefined;
    return { marker, col: this.term.buffer.active.cursorX };
  }

  /** Anchor column 0 of `line`, clamped to the cursor line (markers cannot sit below it). */
  private anchorAtLine(line: number): AnchoredPosition | undefined {
    const offset = Math.min(line, this.cursorLine()) - this.cursorLine();
    const marker = this.term.registerMarker(offset);
    if (!marker) return undefined;
    return { marker, col: 0 };
  }

  private inputText(input: AnchoredPosition): string {
    const line = this.term.buffer.active.getLine(input.marker.line);
    return line ? line.translateToString(true, input.col) : "";
  }

  private outputRange(record: CommandRecord): BufferRange | null {
    if (!record.output || !record.end) return null;
    if (record.output.marker.isDisposed || record.end.marker.isDisposed) return null;
    const startLine = record.output.marker.line;
    const startCol = record.output.col;
    let endLine = record.end.marker.line;
    let endCol = record.end.col;
    if (endCol === 0) {
      // D landed at the start of a line: the output ended on the line above.
      endLine -= 1;
      endCol = this.term.cols;
    }
    if (endLine < startLine || (endLine === startLine && endCol <= startCol)) return null;
    return { startLine, startCol, endLine, endCol };
  }

  private readRange(range: BufferRange): string {
    const buffer = this.term.buffer.active;
    let text = "";
    for (let y = range.startLine; y <= range.endLine; y++) {
      const line = buffer.getLine(y);
      if (!line) break;
      const start = y === range.startLine ? range.startCol : 0;
      const end = y === range.endLine ? range.endCol : undefined;
      const continues = y < range.endLine && buffer.getLine(y + 1)?.isWrapped === true;
      text += line.translateToString(!continues, start, end);
      if (y < range.endLine && !continues) text += "\n";
    }
    return text;
  }

  /**
   * The row where each logical line starts, from the top of the buffer down to
   * the cursor's logical line (inclusive), plus the index of that line.
   */
  private logicalLayout(): { starts: number[]; cursorLogical: number } {
    const buffer = this.term.buffer.active;
    const cursorLine = this.cursorLine();
    const starts: number[] = [];
    for (let y = 0; y <= cursorLine; y++) {
      if (y === 0 || buffer.getLine(y)?.isWrapped !== true) starts.push(y);
    }
    return { starts, cursorLogical: starts.length - 1 };
  }

  /** Index into `starts` of the logical line containing `row` (binary search). */
  private logicalIndexOf(starts: number[], row: number): number {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= row) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private toSnapshotPosition(
    layout: { starts: number[]; cursorLogical: number },
    row: number,
    col: number
  ): SnapshotPosition | undefined {
    if (row < 0 || layout.starts.length === 0) return undefined;
    const index = this.logicalIndexOf(layout.starts, row);
    return {
      line: layout.cursorLogical - index,
      offset: (row - layout.starts[index]) * this.term.cols + col,
    };
  }

  private anchorToSnapshot(
    layout: { starts: number[]; cursorLogical: number },
    anchor: AnchoredPosition | undefined
  ): SnapshotPosition | undefined {
    if (!anchor || anchor.marker.isDisposed) return undefined;
    return this.toSnapshotPosition(layout, anchor.marker.line, anchor.col);
  }

  private fromSnapshotPosition(
    layout: { starts: number[]; cursorLogical: number },
    position: SnapshotPosition | undefined
  ): AnchoredPosition | undefined {
    if (!position) return undefined;
    const index = layout.cursorLogical - position.line;
    if (index < 0 || index >= layout.starts.length || position.line < 0) return undefined;
    const cols = Math.max(1, this.term.cols);
    const start = layout.starts[index];
    const next = layout.starts[index + 1] ?? this.cursorLine() + 1;
    let row = start + Math.floor(position.offset / cols);
    let col = position.offset % cols;
    // Clamp to the logical line's end (a replay can shorten a line whose
    // trailing blanks were not serialized).
    if (row >= next) {
      row = next - 1;
      col = cols;
    }
    const cursorLine = this.cursorLine();
    if (row > cursorLine) return undefined;
    const marker = this.term.registerMarker(row - cursorLine);
    if (!marker) return undefined;
    return { marker, col: Math.min(col, cols) };
  }

  /** The command that ran just before or after `command`, or `null`. */
  private commandNextTo(
    command: MarkedCommand,
    direction: "previous" | "next"
  ): CommandRecord | null {
    const record = this.live(command);
    if (!record) return null;
    const ran = this.records.filter(
      (r) => (r.state === "running" || r.state === "finished") && !r.prompt.isDisposed
    );
    const index = ran.indexOf(record);
    if (index < 0) return null;
    return ran[direction === "previous" ? index - 1 : index + 1] ?? null;
  }

  private promptMarkers(): IMarker[] {
    return this.records.map((r) => r.prompt).filter((m) => !m.isDisposed);
  }

  // ---------------------------------------------------------------------------
  // Navigation + decorations
  // ---------------------------------------------------------------------------

  private navIsCurrent(): boolean {
    return (
      this.nav !== null &&
      !this.nav.marker.isDisposed &&
      this.term.buffer.active.viewportY === this.nav.viewportY
    );
  }

  private scrollToPrompt(marker: IMarker): void {
    this.term.scrollToLine(marker.line);
    this.nav = { marker, viewportY: this.term.buffer.active.viewportY };
    this.flashPrompt(marker);
  }

  /** Briefly highlight a prompt row so the jump target is obvious even without scrolling. */
  private flashPrompt(marker: IMarker): void {
    this.clearFlash();
    const decoration = this.term.registerDecoration({ marker, width: this.term.cols });
    if (!decoration) return;
    decoration.onRender((el) => el.classList.add(PROMPT_FLASH_CLASS));
    const timer = clock.setTimeout(() => this.clearFlash(), PROMPT_FLASH_MS);
    this.flash = { decoration, timer };
  }

  private clearFlash(): void {
    if (!this.flash) return;
    clock.clearTimeout(this.flash.timer);
    this.flash.decoration.dispose();
    this.flash = null;
  }

  private decorate(record: CommandRecord): void {
    if (!this.decorationsEnabled || record.decoration) return;
    if (record.state !== "finished" || record.exitCode === undefined) return;
    if (record.prompt.isDisposed) return;
    const decoration = this.term.registerDecoration({
      marker: record.prompt,
      height: commandMarkRows(record),
    });
    if (!decoration) return;
    const failed = record.exitCode !== 0;
    // Hover text (#5563, #5854): the exit code, for success too, and the run
    // time, so the mark answers "what did it return, how long did it take?"
    // without re-running the command. It is also the mark's accessible name.
    // Shown in the terminal's shared hover tooltip (#9861), not a native title.
    const title = commandMarkLabel(record.exitCode, record.durationMs);
    decoration.onRender((el) => {
      el.classList.add(COMMAND_MARK_CLASS);
      el.classList.toggle(COMMAND_MARK_SUCCESS_CLASS, !failed);
      el.classList.toggle(COMMAND_MARK_FAILURE_CLASS, failed);
      attachTerminalHoverTip(el, this.term, title);
      // A click or Enter opens the mark's menu for this command (#9862).
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
      el.setAttribute("aria-haspopup", "menu");
      el.setAttribute("aria-label", title);
      this.makeMarkActionable(el, record);
    });
    record.decoration = decoration;
  }

  /**
   * Open the mark's menu on a click, Enter or Space (#9862). A press on the
   * mark is kept from xterm, so it starts no text selection. The listeners are
   * added once per element, however often xterm renders it.
   */
  private makeMarkActionable(el: HTMLElement, record: CommandRecord): void {
    if (actionableMarks.has(el)) return;
    actionableMarks.add(el);
    const open = () => {
      hideTerminalHoverTip(this.term, el);
      const rect = el.getBoundingClientRect();
      openCommandMarkMenu({
        tracker: this,
        command: record,
        anchor: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        returnFocus: el.closest(".xterm")?.querySelector<HTMLElement>("textarea") ?? null,
      });
    };
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      open();
    });
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      open();
    });
  }

  private undecorate(record: CommandRecord): void {
    record.decoration?.dispose();
    record.decoration = undefined;
  }

  /**
   * Drop records whose prompt line was trimmed out of the scrollback (or
   * cleared). Records are ordered by line and trimming removes the oldest
   * lines, so only the front is inspected: O(trimmed) per call rather than a
   * walk over every record on every mark (#4354). A disposed newest record
   * means the whole buffer went (e.g. a scrollback clear), so sweep all.
   */
  private prune(): void {
    const records = this.records;
    if (records.length === 0) return;
    if (records[records.length - 1].prompt.isDisposed) {
      const kept: CommandRecord[] = [];
      for (const record of records) {
        if (record.prompt.isDisposed) this.disposeRecord(record);
        else kept.push(record);
      }
      this.records = kept;
      return;
    }
    let trimmed = 0;
    while (trimmed < records.length && records[trimmed].prompt.isDisposed) trimmed++;
    if (trimmed === 0) return;
    for (const record of records.splice(0, trimmed)) this.disposeRecord(record);
  }

  private disposeRecord(record: CommandRecord): void {
    this.undecorate(record);
    record.prompt.dispose();
    record.input?.marker.dispose();
    record.output?.marker.dispose();
    record.end?.marker.dispose();
  }
}

/** Mark elements that already open their menu (#9862). */
const actionableMarks = new WeakSet<HTMLElement>();

// -----------------------------------------------------------------------------
// Per-tab registry — lets the command bridge / palette reach a tab's tracker.
// -----------------------------------------------------------------------------

const trackers = new Map<string, CommandMarkTracker>();

/**
 * Register the tracker for a terminal tab. Returns an unregister function that
 * only removes the entry if it still points at this tracker (a remount may have
 * replaced it already).
 */
export function registerCommandMarkTracker(tabId: string, tracker: CommandMarkTracker): () => void {
  trackers.set(tabId, tracker);
  return () => {
    if (trackers.get(tabId) === tracker) trackers.delete(tabId);
  };
}

/** The tracker for a terminal tab, if one is mounted. */
export function getCommandMarkTracker(tabId: string): CommandMarkTracker | undefined {
  return trackers.get(tabId);
}

/**
 * Why a command-mark command or menu row is off (#10102): the shell sends no
 * command marks. The one wording for this state, in the palette, the terminal
 * menu and a bound key's notice; it names the fix. The Settings ▸ Terminal
 * switch only reaches new sessions, so it names the connection's own hook too.
 */
export const NO_COMMAND_MARKS_REASON =
  "This shell sends no command marks. Turn on the shell hook for this connection, or for new sessions in Settings ▸ Terminal.";

/** Keybinding actions driven by command marks. */
export const COMMAND_MARK_ACTIONS: ReadonlySet<string> = new Set([
  "jump-prev-prompt",
  "jump-next-prompt",
  "select-last-command-output",
  "copy-last-command-output",
]);
