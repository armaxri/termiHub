/**
 * Macro playback scheduler (#1675).
 *
 * Drives a stored macro's recorded {@link MacroStep}s back into a terminal by
 * calling an injector callback for each step, honouring a timing mode and a
 * cancel affordance. The scheduler is intentionally decoupled from the store and
 * from the terminal registry: it takes a plain `inject(data) => Promise<boolean>`
 * callback, so it can be unit-tested with a mock and reused wherever an injector
 * is available.
 *
 * The single injection seam is {@link TerminalRegistry.sendInputToTerminal},
 * which routes through the existing `send_input` choke point (line-ending
 * normalization included). The terminal registry registers that method here via
 * {@link registerTerminalInputInjector} so the store's `playMacro` action can
 * reach it without holding a React ref.
 */
import type { MacroStep } from "@/types/macro";
import { clock } from "@/utils/clock";

/** How inter-step delays are derived during playback. */
export type MacroTimingMode = "real-time" | "fixed" | "instant";

/** Default per-step delay (ms) used by the `fixed` timing mode. */
export const DEFAULT_FIXED_DELAY_MS = 40;

/**
 * Upper bound (ms) applied to any single computed delay. Recorded `real-time`
 * delays can be arbitrarily large (the user paused mid-recording); clamp them so
 * playback never appears to hang for minutes on a single step.
 */
export const MAX_STEP_DELAY_MS = 5000;

/** Injects one chunk of input into a terminal; resolves `true` when delivered. */
export type MacroInjector = (data: string) => Promise<boolean> | boolean;

/** Options controlling how a macro's steps are scheduled. */
export interface MacroPlaybackOptions {
  /** Timing mode governing the delay before each step. */
  timingMode: MacroTimingMode;
  /** Per-step delay (ms) for the `fixed` mode. Defaults to {@link DEFAULT_FIXED_DELAY_MS}. */
  fixedDelayMs?: number;
  /** Clamp for any single computed delay. Defaults to {@link MAX_STEP_DELAY_MS}. */
  maxDelayMs?: number;
  /**
   * Timer seam the inter-step delays sleep through (#5818). Absent → a real
   * `setTimeout`. Injected by the automation runner so its fake clock drives
   * `type-keys` timing; a cancel still ends the wait at once.
   */
  sleep?: (ms: number) => Promise<void> | void;
}

/** Terminal outcome of a playback run. */
export type MacroPlaybackStatus = "completed" | "cancelled" | "error";

/** Result of a finished playback run. */
export interface MacroPlaybackResult {
  status: MacroPlaybackStatus;
  /** Number of steps successfully injected before the run ended. */
  stepsPlayed: number;
  /**
   * Text it typed is left on the input line without an Enter after it (#6926):
   * a stop between keys leaves the part typed so far at the prompt, where the
   * next thing typed is appended to it. Never cleared automatically.
   */
  lineLeft?: boolean;
}

/** Keys that end what is on an input line: Enter (CR or LF), Ctrl+C and Ctrl+U. */
const LINE_ENDS = new Set(["\r", "\n", "\u0003", "\u0015"]);

/**
 * Whether text is left on the input line after `data` is typed, given whether
 * some was left before it (#6926). Enter submits the line, and Ctrl+C or Ctrl+U
 * clear it; anything typed after the last of them stays.
 */
export function lineLeftAfter(before: boolean, data: string): boolean {
  let end = data.length - 1;
  while (end >= 0 && !LINE_ENDS.has(data[end])) end -= 1;
  if (end < 0) return before || data.length > 0;
  return end < data.length - 1;
}

/** Optional lifecycle hooks fired as playback advances. */
export interface MacroPlaybackHooks {
  /** Fired after each step is injected, with the 1-based count and total. */
  onProgress?: (played: number, total: number) => void;
}

/** A running playback that can be awaited or cancelled. */
export interface MacroPlaybackHandle {
  /** Resolves when playback finishes (completed, cancelled, or errored). */
  done: Promise<MacroPlaybackResult>;
  /** Request cancellation; the run stops before the next step is injected. */
  cancel: () => void;
}

/**
 * Compute the delay (ms) to wait before playing `step` at position `index`.
 *
 * The very first step always plays immediately so playback starts promptly
 * regardless of mode. Thereafter:
 * - `instant` — no delay.
 * - `fixed` — a constant `fixedDelayMs` per step, ignoring recorded timing.
 * - `real-time` — the step's recorded `delayMs`, clamped to `[0, maxDelayMs]`.
 */
export function computeStepDelay(
  step: MacroStep,
  index: number,
  options: MacroPlaybackOptions
): number {
  if (index <= 0) return 0;
  const {
    timingMode,
    fixedDelayMs = DEFAULT_FIXED_DELAY_MS,
    maxDelayMs = MAX_STEP_DELAY_MS,
  } = options;
  switch (timingMode) {
    case "instant":
      return 0;
    case "fixed":
      return Math.max(0, Math.min(fixedDelayMs, maxDelayMs));
    case "real-time":
    default:
      return Math.max(0, Math.min(step.delayMs, maxDelayMs));
  }
}

/**
 * Schedule and run a macro's steps through `inject`, honouring `options` and
 * supporting cancellation. Returns a {@link MacroPlaybackHandle} whose `done`
 * promise resolves once the run finishes.
 *
 * If `inject` resolves `false` for any step (e.g. the target session vanished),
 * the run stops with status `error`. Cancellation is checked both before each
 * delay and after it, so a cancel during a long real-time wait stops promptly.
 */
export function runMacroPlayback(
  steps: MacroStep[],
  inject: MacroInjector,
  options: MacroPlaybackOptions,
  hooks?: MacroPlaybackHooks
): MacroPlaybackHandle {
  let cancelled = false;
  let activeTimer: ReturnType<typeof setTimeout> | null = null;
  let wake: (() => void) | null = null;

  const cancel = (): void => {
    cancelled = true;
    if (activeTimer !== null) {
      clock.clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (wake) {
      const resolve = wake;
      wake = null;
      resolve();
    }
  };

  const sleep = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      if (ms <= 0 || cancelled) {
        resolve();
        return;
      }
      wake = resolve;
      if (options.sleep) {
        void Promise.resolve(options.sleep(ms)).then(() => {
          if (wake === resolve) wake = null;
          resolve();
        });
        return;
      }
      activeTimer = clock.setTimeout(() => {
        activeTimer = null;
        wake = null;
        resolve();
      }, ms);
    });

  const done = (async (): Promise<MacroPlaybackResult> => {
    let lineLeft = false;
    for (let i = 0; i < steps.length; i++) {
      if (cancelled) return { status: "cancelled", stepsPlayed: i, lineLeft };
      await sleep(computeStepDelay(steps[i], i, options));
      if (cancelled) return { status: "cancelled", stepsPlayed: i, lineLeft };
      const delivered = await inject(steps[i].data);
      // A send that failed because the run was stopped meanwhile (its tab
      // closed, #9028) is a stop, not an error.
      if (!delivered)
        return { status: cancelled ? "cancelled" : "error", stepsPlayed: i, lineLeft };
      lineLeft = lineLeftAfter(lineLeft, steps[i].data);
      hooks?.onProgress?.(i + 1, steps.length);
    }
    return { status: "completed", stepsPlayed: steps.length, lineLeft };
  })();

  return { done, cancel };
}

/**
 * Injects input into a specific terminal tab; resolves `true` when a session was
 * found and the input sent. Mirrors {@link TerminalRegistry.sendInputToTerminal}.
 */
export type TerminalInputInjector = (tabId: string, data: string) => Promise<boolean>;

let terminalInputInjector: TerminalInputInjector | null = null;

/**
 * Register (or clear, with `null`) the terminal-input injector used by macro
 * playback. The terminal registry provider calls this on mount so the store can
 * inject through the single `send_input` seam without a React ref.
 */
export function registerTerminalInputInjector(fn: TerminalInputInjector | null): void {
  terminalInputInjector = fn;
}

/** The currently-registered terminal-input injector, or `null` when none. */
export function getTerminalInputInjector(): TerminalInputInjector | null {
  return terminalInputInjector;
}

/**
 * Wipes a terminal tab's screen, cursor line included, before its session's
 * scrollback is repainted into it (a Reclaim of a session another desktop took
 * over, #9029). Registered by the terminal registry next to the injector, so a
 * toast's Reclaim clears the screen as the tab's own overlay does.
 */
export type TerminalWiper = (tabId: string) => void;

let terminalWiper: TerminalWiper | null = null;

/** Register (or clear, with `null`) the terminal wiper. */
export function registerTerminalWiper(fn: TerminalWiper | null): void {
  terminalWiper = fn;
}

/** The currently-registered terminal wiper, or `null` when none. */
export function getTerminalWiper(): TerminalWiper | null {
  return terminalWiper;
}

/**
 * Whether a terminal tab's session is attached and can take input through the
 * injector. A tab opened on a live session (a scheduled run's unattended
 * connect, #3527) needs a moment to mount before input can reach it.
 */
export type TerminalReadyProbe = (tabId: string) => boolean;

let terminalReadyProbe: TerminalReadyProbe | null = null;

/**
 * Register (or clear, with `null`) the terminal-ready probe. The terminal
 * registry provider registers it next to the input injector.
 */
export function registerTerminalReadyProbe(fn: TerminalReadyProbe | null): void {
  terminalReadyProbe = fn;
}

/**
 * Whether `tabId` can take input now. With no registry mounted (headless
 * tests) there is nothing to wait for, so every tab counts as ready.
 */
export function isTerminalReady(tabId: string): boolean {
  return terminalReadyProbe ? terminalReadyProbe(tabId) : true;
}
