/**
 * Read a terminal's non-text state for the `inspectTerminal` bridge verb
 * (#4013): its OSC 133 command marks (#3415), its inline-image store,
 * its xterm selection (#6267) and its input's accessible description and
 * focus (#8513). Marks and images live in
 * per-tab registries the terminal fills on mount; the selection comes from the
 * tab's xterm, which the caller passes in.
 */
import { getInlineImagesController } from "@/components/Terminal/inlineImages";
import { getCommandMarkTracker } from "@/services/commandMarks";
import type { TerminalInspection } from "./protocol";

/** The part of xterm's API the selection read needs. */
export interface SelectionSource {
  hasSelection(): boolean;
  getSelection(): string;
  /** xterm's hidden input; absent before the terminal is opened. */
  readonly textarea?: HTMLTextAreaElement | undefined;
}

/**
 * The terminal input's `aria-describedby`, the text of the element it names,
 * and whether the input has focus (#8513). `null` without an input.
 */
export function inspectTerminalInput(
  input: HTMLTextAreaElement | undefined
): TerminalInspection["input"] {
  if (!input) return null;
  const describedBy = input.getAttribute("aria-describedby");
  const description = describedBy
    ? describedBy
        .split(/\s+/)
        .map((id) => input.ownerDocument.getElementById(id)?.textContent ?? "")
        .join(" ")
        .trim()
    : null;
  return {
    describedBy,
    description: description || null,
    focused: input.ownerDocument.activeElement === input,
  };
}

/**
 * The hidden state of the terminal mounted for `tabId`, or `undefined` when
 * neither a command-mark tracker, an inline-images controller nor an `xterm`
 * is there for it (no terminal).
 */
export function inspectTerminal(
  tabId: string,
  xterm?: SelectionSource
): TerminalInspection | undefined {
  const tracker = getCommandMarkTracker(tabId);
  const images = getInlineImagesController(tabId);
  if (!tracker && !images && !xterm) return undefined;
  return {
    commandMarks: tracker
      ? {
          commands: tracker
            .getCommands()
            .map((c) => ({ state: c.state, exitCode: c.exitCode ?? null })),
          lastCommandOutput: tracker.getLastCommandOutput(),
        }
      : null,
    inlineImages: images
      ? { active: images.isActive(), storageUsage: images.storageUsage() }
      : null,
    selection: xterm?.hasSelection() ? xterm.getSelection() : null,
    input: inspectTerminalInput(xterm?.textarea),
  };
}
