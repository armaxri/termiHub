import { createElement, type ReactElement } from "react";
import { Ban } from "lucide-react";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { StatusDot } from "@/components/ui/StatusDot";
import { t } from "@/i18n/catalog";
import type { TreeRowMarkTone, TreeRowMarkWord } from "./TreeListRow";

/** What a word mark is given: the word it shows and what it says. */
export interface WordMark {
  word: TreeRowMarkWord;
  /** Its tooltip and accessible name: it starts with the word the row shows. */
  text: string;
}

/** Whether `text` starts with `word` as a whole word, case aside ("Offline · …"). */
export function startsWithWord(text: string, word: string): boolean {
  const head = text.slice(0, word.length);
  const next = text.charAt(word.length);
  return head.toLowerCase() === word.toLowerCase() && !/[\p{L}\p{N}]/u.test(next);
}

/**
 * The `word` and `text` of a `TreeRowMark` that shows a word (#8163):
 * one call gives both, so what the mark says (its tooltip, its accessible
 * name) starts with the word the row shows: "Off", "Offline · Its agent is not
 * connected". A first detail that already starts with the word stands as it
 * is ("Waiting for agent · until 14:32"); empty details are left out. Spread
 * it on the mark: `<TreeRowMark {...wordMark("treeRow.mark.off")} />`.
 */
export function wordMark(
  word: TreeRowMarkWord,
  ...details: readonly (string | null | undefined | false)[]
): WordMark {
  const shown = t(word);
  const said = details.filter((detail): detail is string => !!detail && detail.trim() !== "");
  const lead = said.length > 0 && startsWithWord(said[0], shown) ? [] : [shown];
  return { word, text: [...lead, ...said].join(" · ") };
}

/** What a {@link blockedMark} is given: its icon, its tone and what it says. */
export interface BlockedMark {
  /** Its tooltip and accessible name: it starts with "Blocked". */
  text: string;
  /** Amber: it waits for the user to change something; it did not fail. */
  tone: TreeRowMarkTone;
  /** The one glyph for the state, never a failure's or a warning's glyph. */
  children: ReactElement;
}

/** The word a {@link blockedMark} says first. */
export const BLOCKED_WORD = "treeRow.mark.blocked" satisfies TreeRowMarkWord;

/** The tone of every {@link blockedMark}. */
export const BLOCKED_TONE: TreeRowMarkTone = "warning";

/**
 * The glyph of every held-back state, the "no" sign: a {@link blockedMark} and
 * a plugin catalog badge that holds an install back (#8239) both draw it, in
 * {@link BLOCKED_TONE}.
 */
export const BLOCKED_GLYPH = Ban;

/**
 * What a held-back thing says, wherever it says it (#8205): "Blocked · <why>",
 * the words of a {@link blockedMark}. The editor footer, the run dialog, the
 * palette, step badges and the reasons a run is refused with lead with it, so
 * "cannot run until something changes" has one word, never "Will not run" or
 * "Cannot run". A first detail that already says "Blocked" stands as it is.
 */
export function blockedText(...details: readonly (string | null | undefined | false)[]): string {
  return wordMark(BLOCKED_WORD, ...details).text;
}

/**
 * The one mark for a row held back until something changes (#8200): an
 * automation that cannot run (experimental features or local programs off, a
 * deleted step) and a plugin a switch or trust step holds back. Both lists
 * drew it their own way (a red "no" sign, an amber triangle that read as the
 * plugin's red "Error" triangle but for its colour). It is the amber "no" sign
 * in every list, and what it says starts with "Blocked": "Blocked · Native
 * plugins are switched off. …". Spread it on the mark:
 * `<TreeRowMark {...blockedMark(reason)} testId="…" />`.
 */
export function blockedMark(
  ...details: readonly (string | null | undefined | false)[]
): BlockedMark {
  return {
    text: blockedText(...details),
    tone: BLOCKED_TONE,
    children: createElement(BLOCKED_GLYPH, { size: ICON_SIZE.xs, "aria-hidden": true }),
  };
}

/** What a {@link failureMark} or {@link warningMark} is given: what it says, its tone, its glyph. */
export type StateMark = BlockedMark;

/** The tone of every {@link failureMark}: red, it failed. */
export const FAILURE_TONE: TreeRowMarkTone = "error";

/** The tone of every {@link warningMark}: amber, it wants a look but did not fail. */
export const WARNING_TONE: TreeRowMarkTone = "warning";

/** A row mark's glyph for a meaning, tagged with it (`data-icon`) for the tests. */
function meaningGlyph(meaning: "failure" | "warning", className?: string): ReactElement {
  const props = { size: ICON_SIZE.xs, "aria-hidden": true, "data-icon": meaning, className };
  return createElement(MEANING_ICONS[meaning], props);
}

/**
 * The failure glyph (`MEANING_ICONS.failure`, the crossed octagon), for a mark's
 * child, or beside a count of failures in a group's line (#8419).
 */
export function failureGlyph(className?: string): ReactElement {
  return meaningGlyph("failure", className);
}

/**
 * The warning glyph (`MEANING_ICONS.warning`, the triangle), as {@link failureGlyph}:
 * also beside the state of a service that runs but fails, wherever it is said (#8499).
 */
export function warningGlyph(className?: string): ReactElement {
  return meaningGlyph("warning", className);
}

/**
 * The glyph of a service that runs but does not work (#8499), beside its state
 * outside its row (its Activity, its Open connections chip, a group's count):
 * the triangle of its row's {@link warningMark}, amber wherever it sits.
 */
export function failingGlyph(className?: string): ReactElement {
  return warningGlyph([MEANING_TONE_CLASS.warning, className].filter(Boolean).join(" "));
}

/**
 * The one mark for a row whose last attempt failed (#8206): a service that
 * did not start, a schedule's or an automation's failed run, a monitor that is
 * down, a broken plugin. Red, and its own glyph, so it differs from a
 * {@link warningMark} by more than colour (WCAG 1.4.1). Spread it on the mark:
 * `<TreeRowMark {...failureMark(said)} testId="…" />`.
 */
export function failureMark(text: string): StateMark {
  return { text, tone: FAILURE_TONE, children: failureGlyph() };
}

/**
 * The one mark for a row that wants a look but did not fail (#8206): a
 * running service's risk, a schedule's run that did not happen, an overdue
 * monitor. Amber, with the warning triangle every list shares.
 */
export function warningMark(text: string): StateMark {
  return { text, tone: WARNING_TONE, children: warningGlyph() };
}

/** What an {@link updateMark} is given: what it says and its dot. */
export interface UpdateMark {
  /** Its tooltip and accessible name: "Update available", "Update waits for …". */
  text: string;
  /** The amber notice dot every update shows. */
  children: ReactElement;
}

/**
 * The one mark for an update offered or waiting for a step (#6901, #8256): a
 * plugin with an update and a remote agent whose update is available or
 * waits. The amber notice dot of the status bar's chips, the gear and the
 * Settings nav (docs/copy-style.md "Needs attention"), never the warning
 * triangle: an update the user may defer is no problem. Spread it on the mark:
 * `<TreeRowMark {...updateMark(said)} testId="…" />`.
 */
export function updateMark(text: string): UpdateMark {
  return {
    text,
    children: createElement(StatusDot, { tone: "notice", size: "sm", ariaHidden: true }),
  };
}
