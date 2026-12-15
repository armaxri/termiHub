/**
 * The local foreground-process probe behind the close confirm (#6804).
 *
 * The "Only when a program is running" choice (#6751) tells an idle prompt
 * from a running program by the shell's OSC 133 marks. A local shell without
 * shell integration (or cmd) never sends them, so its activity is `unknown`
 * and every close asked. The backend can read what runs in a local shell's
 * PTY foreground instead (Unix: the foreground process group); this module
 * asks it, only for the tabs whose marks cannot tell.
 *
 * The close flows decide synchronously, and the probe is an IPC round trip.
 * {@link withProbedActivity} bridges the two: with nothing to probe it runs
 * the decision at once (as before); otherwise it runs it once every probe has
 * answered, or failed, or timed out. A probe that does not answer leaves the
 * tab `unknown`, so the close still asks: the probe can only remove a confirm
 * for a session the operating system reports idle, never add a silent close.
 */
import { sessionForegroundProgram } from "@/services/api";
import type { CommandActivity } from "@/services/commandMarks";
import type { TerminalTab } from "@/types/terminal";
import { clock, type TimerHandle } from "@/utils/clock";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import { tabCommandActivity } from "@/utils/tabLiveSession";

/** Longest a close waits for the probe before it asks anyway. */
export const FOREGROUND_PROBE_TIMEOUT_MS = 400;

/** Longest program name the probe reports, like a typed command's. */
const MAX_PROGRAM_NAME = 40;

/** The tab fields the probe needs. */
export type ProbeableTab = Pick<TerminalTab, "id" | "sessionId" | "connectionType">;

/** Probe answers by tab id, for {@link tabCommandActivity}. */
export type ProbedActivity = ReadonlyMap<string, CommandActivity>;

const NO_ANSWERS: ProbedActivity = new Map();
const UNKNOWN: CommandActivity = { state: "unknown" };

/**
 * Whether the probe could tell more about `tab` than its OSC 133 marks: a
 * local shell with a session whose marks say `unknown`. Remote sessions and
 * WSL keep `unknown` (their processes are not this machine's PTY's), as does
 * Windows, where the backend answers `null`.
 */
export function needsForegroundProbe(tab: ProbeableTab): boolean {
  return (
    tab.connectionType === "local" &&
    !!tab.sessionId &&
    tabCommandActivity(tab.id).state === "unknown"
  );
}

function shortName(name: string | null | undefined): string | null {
  if (!name) return null;
  return name.length > MAX_PROGRAM_NAME ? `${name.slice(0, MAX_PROGRAM_NAME - 1)}…` : name;
}

/**
 * What the backend says runs in `tab`'s foreground: `idle` when it is the
 * shell itself, `running` (with the program's name) when it is another
 * program, `unknown` when the backend cannot tell, fails or takes longer than
 * {@link FOREGROUND_PROBE_TIMEOUT_MS}.
 */
export async function probeTabActivity(tab: ProbeableTab): Promise<CommandActivity> {
  const sessionId = tab.sessionId;
  if (!sessionId) return UNKNOWN;
  let timer: TimerHandle | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = clock.setTimeout(() => resolve(null), FOREGROUND_PROBE_TIMEOUT_MS);
  });
  try {
    const program = await Promise.race([sessionForegroundProgram(sessionId), timeout]);
    if (!program) return UNKNOWN;
    return program.isShell
      ? { state: "idle" }
      : { state: "running", command: shortName(program.name) };
  } catch (err) {
    frontendLog("terminal", `foreground probe for ${sessionId} failed: ${errorMessage(err)}`);
    return UNKNOWN;
  } finally {
    clock.clearTimeout(timer);
  }
}

/**
 * The probe's answers for those of `tabs` that need one
 * ({@link needsForegroundProbe}), asked in parallel. Never rejects; it settles
 * within {@link FOREGROUND_PROBE_TIMEOUT_MS} or so.
 */
export async function probeTabsActivity(tabs: readonly ProbeableTab[]): Promise<ProbedActivity> {
  const pending = tabs.filter(needsForegroundProbe);
  if (pending.length === 0) return NO_ANSWERS;
  const answers = await Promise.all(
    pending.map(async (tab) => [tab.id, await probeTabActivity(tab)] as const)
  );
  return new Map(answers);
}

/**
 * Run `decide` with the probe's answers for those of `tabs` that need one
 * ({@link needsForegroundProbe}): at once, synchronously, when none does or
 * `probe` is false, else once every probe has settled. Probes run in
 * parallel. `waited` tells `decide` it runs later: it must then re-check
 * anything that may have changed meanwhile (a tab may be gone).
 */
export function withProbedActivity(
  tabs: readonly ProbeableTab[],
  decide: (probed: ProbedActivity, waited: boolean) => void,
  probe = true
): void {
  const pending = probe ? tabs.filter(needsForegroundProbe) : [];
  if (pending.length === 0) {
    decide(NO_ANSWERS, false);
    return;
  }
  void probeTabsActivity(pending).then(
    (answers) => decide(answers, true),
    (err: unknown) => frontendLog("terminal", `close after foreground probe: ${errorMessage(err)}`)
  );
}
