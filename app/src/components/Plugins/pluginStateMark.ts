import type { ReactElement } from "react";
import type { TreeRowMarkTone, TreeRowMarkWord } from "@/components/Sidebar/TreeListRow";
import {
  blockedMark,
  failureMark,
  FAILURE_TONE,
  failureGlyph,
  wordMark,
} from "@/components/Sidebar/wordMark";
import { pluginDotState, pluginRowMarker, type PluginDisplayState } from "./pluginPresentation";

/** Which state a {@link PluginStateMark} says. */
export type PluginStateMarkKind = "failure" | "blocked" | "crashed" | "off";

/**
 * A plugin's state as its row's mark draws it (#8147, #8200, #8206) and as its
 * detail page's pill and banner draw it (#8227): one source, so the page and
 * the row cannot say the same state two ways. Spread its `mark` on a
 * `TreeRowMark`.
 */
export interface PluginStateMark {
  kind: PluginStateMarkKind;
  /** The one word for the state, the pill's label: "Error", "Blocked", "Crashed", "Off". */
  label: string;
  /** The row's mark: spread it on a `TreeRowMark`. */
  mark: PluginRowMarkProps;
  /**
   * The glyph the page's banner for the state draws: the row's glyph, or the
   * failure octagon for a Crashed plugin, whose row shows a word.
   */
  glyph?: ReactElement;
}

/** What a plugin's row mark is drawn with, from the shared mark helpers. */
export interface PluginRowMarkProps {
  /** What the mark says: its tooltip and accessible name, led by the word. */
  text: string;
  /** Red for a failure and Crashed, amber for Blocked, muted for Off. */
  tone: TreeRowMarkTone;
  /** The word the row shows instead of a glyph (Crashed, Off). */
  word?: TreeRowMarkWord;
  /** The glyph the row shows (the failure octagon, the Blocked "no" sign). */
  children?: ReactElement;
}

/** What {@link pluginStateMark} needs besides the state. */
export interface PluginStateMarkInput {
  /** The host switched it off after it crashed (#8176). */
  crashed: boolean;
  /** Why the host switched it off, in the list's words. */
  reason?: string;
  /** What switch or trust step holds it back, and how to free it (#6922). */
  held?: string;
}

/**
 * The mark for a plugin's state, the most urgent first (#8147): a failure, a
 * plugin a switch holds back ("Blocked", #8200), one the host switched off
 * after crashes ("Crashed", #8176), a switched-off one ("Off"). `null`
 * for a plugin that is on: its row shows no state mark, its pill the green dot.
 *
 * A crash is a failure, not a warning (#8286): the plugin broke, it did not
 * merely want a look. So Crashed is red, and its banner draws the failure
 * octagon (`MEANING_ICONS.failure`), the glyph the terminal pane's plugin
 * crash strip draws for the same crash.
 */
export function pluginStateMark(
  state: PluginDisplayState,
  { crashed, reason, held }: PluginStateMarkInput
): PluginStateMark | null {
  const label = pluginRowMarker(state, crashed);
  if (label === null) return null;
  const dot = pluginDotState(state);
  if (dot === "error") {
    const mark = failureMark(label);
    return { kind: "failure", label, mark, glyph: mark.children };
  }
  if (dot === "waiting") {
    // The one "Blocked" mark of every list (#8200), not the failure's mark in another colour.
    const mark = blockedMark(held);
    return { kind: "blocked", label, mark, glyph: mark.children };
  }
  if (crashed) {
    // Not the muted "Off" of a plugin the user switched off (#8176), and red:
    // a crash is a failure, as the pane's crash strip says it (#8286).
    const mark = { ...wordMark("plugin.mark.crashed", reason), tone: FAILURE_TONE };
    return { kind: "crashed", label, mark, glyph: failureGlyph() };
  }
  // The word the row shows is what its tooltip and accessible name say (#8163).
  return { kind: "off", label, mark: { ...wordMark("treeRow.mark.off", reason), tone: "muted" } };
}
