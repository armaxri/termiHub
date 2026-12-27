import { Info } from "lucide-react";
import { toast, type ToastFailure } from "@/components/ui";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import type { IpcErrorCode } from "@/types/generated/IpcErrorCode";
import { backendErrorMessage, parseBackendError } from "@/utils/backendErrorCode";
import { useDiagnosticsDialogStore } from "@/components/Diagnostics/diagnosticsDialogStore";
import { t, tf } from "@/i18n/catalog";
import type { AgentUpdateFailureKind } from "./agentUpdateFailureKind";
import { quoteName } from "@/utils/joinWords";
import { outcomeSurfaceShowing } from "@/components/Sidebar/outcomeSurface";

export type { AgentUpdateFailureKind } from "./agentUpdateFailureKind";
export { AGENT_UPDATE_FAILURE_KINDS } from "./agentUpdateFailureKind";

/** The refusal codes the backend tags an agent update failure with. */
const REFUSAL_KINDS: Partial<Record<IpcErrorCode, AgentUpdateFailureKind>> = {
  update_signature_rejected: "signature",
  update_downgrade_refused: "downgrade",
  update_unauthorized: "unauthorized",
};

/** Host-side apply failures by typed IPC error code (#7882). */
const HOST_KINDS: Partial<Record<IpcErrorCode, AgentUpdateFailureKind>> = {
  disk_full: "diskFull",
  permission_denied: "noWriteAccess",
};

/**
 * Read a rejected update call's kind. The agent's refusals come only from
 * their typed IPC code, never from text. A full disk or a missing write access
 * comes from its code too; the agent relays an uncoded OS error for a failed
 * apply, so its fixed strerror text ("No space left on device", "Permission
 * denied") is the fallback, as setup's transfer failures read it (#7882).
 */
export function agentUpdateFailureKind(err: unknown): AgentUpdateFailureKind {
  const { code } = parseBackendError(err);
  const typed = code !== undefined ? (code as IpcErrorCode) : undefined;
  const coded = typed !== undefined && (REFUSAL_KINDS[typed] ?? HOST_KINDS[typed]);
  if (coded) return coded;
  const text = backendErrorMessage(err).toLowerCase();
  if (/no space left|disk quota|quota exceeded|disk full|os error 28\b/.test(text)) {
    return "diskFull";
  }
  if (/permission denied|os error 13\b/.test(text)) return "noWriteAccess";
  return "failed";
}

/**
 * What one agent update outcome means (#8244): `failure` when the update did
 * not happen and something went wrong, `info` when nothing went wrong and
 * there is nothing to do (the agent already runs a newer version). No outcome
 * is a warning: a refused or failed update is a failure, not "wants a look".
 */
export type AgentUpdateOutcomeMeaning = "failure" | "info";

/**
 * The one meaning per kind (#8244). The update strip and the toast both read
 * it, so a refused update never shows a warning triangle in the strip and a
 * failure octagon in the toast for the same event.
 */
const OUTCOME_MEANING: Record<AgentUpdateFailureKind, AgentUpdateOutcomeMeaning> = {
  signature: "failure",
  downgrade: "info",
  unauthorized: "failure",
  noWriteAccess: "failure",
  diskFull: "failure",
  rolledBack: "failure",
  notStarting: "failure",
  versionMismatch: "failure",
  failed: "failure",
};

/** The meaning of an agent update outcome of `kind` (see {@link AgentUpdateOutcomeMeaning}). */
export function agentUpdateOutcomeMeaning(kind: AgentUpdateFailureKind): AgentUpdateOutcomeMeaning {
  return OUTCOME_MEANING[kind];
}

/**
 * How a meaning is drawn (#8244): the glyph and its tone class, the same the
 * toast of that meaning draws. A failure is the app-wide crossed octagon in
 * red (`MEANING_TONE_CLASS.failure`); info is the toast's info glyph in
 * `--color-info` (the strip's own class, as the info toast tones it).
 */
export const AGENT_UPDATE_MEANING_LOOK = {
  failure: { Icon: MEANING_ICONS.failure, toneClass: MEANING_TONE_CLASS.failure },
  info: { Icon: Info, toneClass: "agent-update-banner__icon--info" },
} as const satisfies Record<
  AgentUpdateOutcomeMeaning,
  { Icon: typeof MEANING_ICONS.failure; toneClass: string }
>;

/** What the user is told about a failed agent update. */
export interface AgentUpdateFailureCopy {
  /**
   * Toast title, "Couldn't <verb> <thing>" (`docs/copy-style.md`). A refused
   * signature says "verify", so the one security failure stays distinct from
   * every other failed update. An `info` outcome (a downgrade, #8244) says
   * what is so, never "Couldn't …": nothing failed.
   */
  title: string;
  /** One plain sentence: what happened. */
  summary: string;
  /** One plain sentence: what to do next. */
  nextStep: string;
  /**
   * Whether "Retry" is offered. Never after a refused signature (the binary
   * was refused, not lost) or a refusal that needs a reconnect first.
   */
  retryable: boolean;
}

/** Details some kinds name. */
export interface AgentUpdateFailureContext {
  /** The agent's display name. */
  agentName: string;
  /** The version running again after a rollback (`rolledBack`). */
  restoredVersion?: string;
  /** The underlying reason, for the generic `failed` kind. */
  reason?: string;
  /** The version the agent reports after the update (`versionMismatch`). */
  installedVersion?: string;
  /** The version the update was meant to install (`versionMismatch`). */
  expectedVersion?: string;
  /** The version the agent runs now (`downgrade`). */
  currentVersion?: string;
  /** The version the update offered (`downgrade`). */
  targetVersion?: string;
}

/** The copy for each kind of agent update failure (#7126). */
export function describeAgentUpdateFailure(
  kind: AgentUpdateFailureKind,
  {
    agentName,
    restoredVersion,
    reason,
    installedVersion,
    expectedVersion,
    currentVersion,
    targetVersion,
  }: AgentUpdateFailureContext
): AgentUpdateFailureCopy {
  const title = `Couldn't update the agent on ${quoteName(agentName)}`;
  switch (kind) {
    case "signature":
      return {
        // The name is in the title, so the reason keeps its next step within
        // the toast's length cap however long the name is (#8259).
        title: `Couldn't verify the update for ${quoteName(agentName)}`,
        summary: "The new version failed its signature check. Nothing was changed.",
        nextStep: refusedNextStep("signature"),
        retryable: false,
      };
    case "downgrade":
      // Reconnecting changes nothing: the agent already runs the newer one (#7882).
      // Nothing failed, so the title is not "Couldn't …" (#8244).
      return {
        title: tf("agent.update.downgrade.title", { agent: agentName }),
        summary: newerAgent(currentVersion, targetVersion),
        nextStep: refusedNextStep("downgrade"),
        retryable: false,
      };
    case "unauthorized":
      return {
        title,
        summary: "termiHub isn't allowed to update this agent over this connection.",
        nextStep: refusedNextStep("unauthorized"),
        retryable: false,
      };
    case "noWriteAccess":
      return {
        title,
        summary: t("agent.update.noWriteAccess.summary"),
        nextStep: refusedNextStep("noWriteAccess"),
        retryable: false,
      };
    case "diskFull":
      // Retrying at once cannot help (#7882): space has to be freed first.
      return {
        title,
        summary: t("agent.update.diskFull.summary"),
        nextStep: t("agent.update.diskFull.next"),
        retryable: false,
      };
    case "rolledBack":
      return {
        title,
        summary: restoredVersion
          ? `The new version did not start; v${restoredVersion} is running again.`
          : "The new version did not start; the previous version is running again.",
        nextStep: refusedNextStep("rolledBack"),
        retryable: false,
      };
    case "notStarting":
      // The agent does not run, so it cannot send its log: name where it is.
      return {
        title,
        summary: "The new version was installed but does not start.",
        nextStep: t("agent.update.next.readLogPath"),
        retryable: false,
      };
    case "versionMismatch":
      return {
        title,
        summary:
          installedVersion && expectedVersion
            ? `The agent now reports v${installedVersion} instead of v${expectedVersion}.`
            : "The agent now reports a different version than the update installs.",
        nextStep: t("agent.update.next.exportLog"),
        retryable: false,
      };
    case "failed": {
      const why = plainReason(reason);
      return {
        title,
        summary: why ? `${why}.` : "The update did not finish.",
        nextStep: "Try again.",
        retryable: true,
      };
    }
  }
}

/**
 * "The agent runs v0.7.0, newer than v0.6.0." — or, when the versions this
 * desktop knows do not show that (stale or missing), without them.
 */
function newerAgent(currentVersion?: string, targetVersion?: string): string {
  return currentVersion && targetVersion && isNewerVersion(currentVersion, targetVersion)
    ? tf("agent.update.downgrade.versions", { current: currentVersion, target: targetVersion })
    : t("agent.update.downgrade.plain");
}

/** Whether dotted version `a` is newer than `b` (numeric parts; a suffix is ignored). */
function isNewerVersion(a: string, b: string): boolean {
  const parts = (v: string) =>
    v
      .split(/[-+]/)[0]
      .split(".")
      .map((p) => Number.parseInt(p, 10) || 0);
  const [pa, pb] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/** Kinds whose next step reads the agent's log from the diagnostics bundle (#4519). */
const LOG_KINDS: ReadonlySet<AgentUpdateFailureKind> = new Set(["rolledBack", "versionMismatch"]);

/**
 * Whether a failure of `kind` leaves the offered version refused (#7882):
 * applying the same version again cannot work, so the update strip stops
 * offering it until another version is offered. A full disk is not one: once
 * space is freed, updating again can work.
 */
export function isRefusedKind(kind: AgentUpdateFailureKind): boolean {
  return REFUSED_STRIP[kind] !== undefined;
}

/** What the update strip shows for a refused version (#7882). */
export interface RefusedUpdateCopy {
  /** "v0.6.0 was refused: signature check failed". */
  title: string;
  /** The one next step, which can succeed: the toast's {@link AgentUpdateFailureCopy.nextStep}. */
  note: string;
  /** The strip's one action: set the agent up again, or nothing but Dismiss. */
  action: "setup" | "dismiss";
}

/** A catalog id that takes no parameters. */
type CatalogId = Parameters<typeof t>[0];

/**
 * The refused kinds (#7882): the strip's title, its one action, and the one
 * next step (#8259). The toast and the strip both read `next`, so they never
 * name different next steps for the same event, and the strip's button is the
 * action that next step names. A signature refusal says to set the agent up
 * again: the offered file can't be trusted, and setup installs a copy this
 * termiHub resolves and verifies itself, never the refused file.
 */
const REFUSED_STRIP: Partial<
  Record<
    AgentUpdateFailureKind,
    {
      title: Parameters<typeof tf>[0];
      next: CatalogId;
      /** A sentence before the next step that the strip shows (the toast's summary says it). */
      lead?: CatalogId;
      action: RefusedUpdateCopy["action"];
    }
  >
> = {
  signature: {
    title: "agent.update.refused.signature.title",
    next: "agent.update.refused.signature.next",
    action: "setup",
  },
  downgrade: {
    title: "agent.update.refused.downgrade.title",
    next: "agent.update.next.nothingToDo",
    action: "dismiss",
  },
  unauthorized: {
    title: "agent.update.refused.unauthorized.title",
    next: "agent.update.next.setUpAgain",
    action: "setup",
  },
  noWriteAccess: {
    title: "agent.update.refused.noWriteAccess.title",
    next: "agent.update.noWriteAccess.next",
    action: "setup",
  },
  rolledBack: {
    title: "agent.update.refused.rolledBack.title",
    lead: "agent.update.refused.rolledBack.lead",
    next: "agent.update.refused.rolledBack.next",
    action: "setup",
  },
};

/** The one next step for a refused `kind`, as the toast and the strip both say it (#8259). */
function refusedNextStep(kind: AgentUpdateFailureKind): string {
  return t((REFUSED_STRIP[kind] ?? REFUSED_STRIP.signature!).next);
}

/**
 * Kinds whose next step is setting the agent up again (#8521): the refused
 * kinds whose strip offers "Set up agent…", and a new version that does not
 * start or reports another version, whose next step names it too. Their
 * toast offers the same "Set up agent…" the strip does, so the next step it
 * names is one click away.
 */
const SETUP_KINDS: ReadonlySet<AgentUpdateFailureKind> = new Set([
  ...(Object.keys(REFUSED_STRIP) as AgentUpdateFailureKind[]).filter(
    (kind) => REFUSED_STRIP[kind]?.action === "setup"
  ),
  "notStarting",
  "versionMismatch",
]);

/** Whether the next step for a failure of `kind` is setting the agent up again (#8521). */
export function offersSetup(kind: AgentUpdateFailureKind): boolean {
  return SETUP_KINDS.has(kind);
}

/**
 * Whether updating again would end the same way (#8521): a refused version, a
 * new version that does not start or that reports another version. The
 * Update agent dialog then closes instead of offering Update again; only a
 * full disk (once space is freed) and an unexplained failure (Retry) can go
 * another way.
 */
export function updateAgainRepeats(kind: AgentUpdateFailureKind): boolean {
  return isRefusedKind(kind) || kind === "notStarting" || kind === "versionMismatch";
}

/** The strip copy for a version refused with `kind` (see {@link isRefusedKind}). */
export function describeRefusedUpdate(
  kind: AgentUpdateFailureKind,
  { version, currentVersion }: { version: string; currentVersion?: string }
): RefusedUpdateCopy {
  const entry = REFUSED_STRIP[kind] ?? REFUSED_STRIP.signature!;
  // A downgrade names the versions; others show their fixed lead, if any.
  let lead = entry.lead !== undefined ? t(entry.lead) : undefined;
  if (kind === "downgrade") lead = newerAgent(currentVersion, version);
  const next = refusedNextStep(kind);
  return {
    title: tf(entry.title, { version }),
    note: lead ? `${lead} ${next}` : next,
    action: entry.action,
  };
}

/**
 * The backend's reason without the prefixes that only repeat the title
 * ("Remote agent error:", "Failed to apply update:"), as one sentence start.
 */
function plainReason(reason: string | undefined): string | undefined {
  let text = reason?.trim() ?? "";
  for (;;) {
    const next = text.replace(/^(remote agent error|failed to apply update):\s*/i, "");
    if (next === text) break;
    text = next;
  }
  text = text.replace(/[.\s]+$/, "");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : undefined;
}

/** How {@link reportAgentUpdateFailure} raises its toast. */
export interface AgentUpdateFailureOptions {
  /** Test id base: the toast is `<testId>-<kind>`, its buttons `<testId>-retry|setup|diagnostics`. */
  testId: string;
  /** Explicit toast id, to replace a progress toast in place. */
  id?: string;
  /** Run the update again; offered as "Retry" only where the kind allows it. */
  onRetry?: () => void;
  /** Open the agent's setup; offered as "Set up agent…" where that is the next step (#8521). */
  onSetupAgent?: () => void;
  /**
   * The agent the update was for. While its update strip shows the refusal on
   * screen, no toast repeats it (#9169): a toast `id` (a progress toast) is
   * taken down, and the refusal is only recorded in Recent notifications,
   * with its buttons (#9498).
   */
  agentId?: string;
}

/**
 * Raise an agent update that did not happen (#7126) in its kind's meaning
 * ({@link agentUpdateOutcomeMeaning}, #8244). A failure is a
 * {@link toast.failure}: the kind's "Couldn't …" title, its sentence and next
 * step as the reason, and "Retry" (calling `onRetry`) only where the kind
 * allows it. A kind whose next step is setting the agent up again offers
 * "Set up agent…" (calling `onSetupAgent`, #8521), the strip's own action. A
 * kind whose next step reads the agent's log offers "Export diagnostics…",
 * which bundles it (#7882), beside "Set up agent…" when both apply. Never the async Button's generic
 * "Couldn't complete that action". An info outcome (a downgrade: nothing to
 * do) is a neutral {@link toast.info} with its sentence and next step. With
 * `agentId`, no toast is raised while that agent's update strip shows the
 * refusal on screen (#9169); it is recorded quietly (#9498).
 */
export function reportAgentUpdateFailure(
  kind: AgentUpdateFailureKind,
  context: AgentUpdateFailureContext,
  options: AgentUpdateFailureOptions
): void {
  // Its strip shows it: no toast, but Recent notifications keeps it (#9498).
  const quiet = options.agentId !== undefined && outcomeSurfaceShowing("update", options.agentId);
  const copy = describeAgentUpdateFailure(kind, context);
  if (agentUpdateOutcomeMeaning(kind) === "info") {
    // toast-policy: explains-outcome — the update did not run: nothing to do
    toast.info(copy.title, {
      id: options.id,
      description: `${copy.summary} ${copy.nextStep}`,
      testId: `${options.testId}-${kind}`,
      quiet,
    });
    return;
  }
  const setup: ToastFailure["action"] =
    options.onSetupAgent && offersSetup(kind)
      ? {
          label: t("agent.update.refused.setup"),
          onClick: options.onSetupAgent,
          testId: `${options.testId}-setup`,
        }
      : undefined;
  const diagnostics: ToastFailure["action"] = LOG_KINDS.has(kind)
    ? {
        label: t("agent.update.exportDiagnostics"),
        onClick: () => useDiagnosticsDialogStore.getState().setExportOpen(true),
        testId: `${options.testId}-diagnostics`,
      }
    : undefined;
  toast.failure({
    id: options.id,
    title: copy.title,
    reason: `${copy.summary} ${copy.nextStep}`,
    testId: `${options.testId}-${kind}`,
    retry: copy.retryable ? options.onRetry : undefined,
    retryTestId: `${options.testId}-retry`,
    // The next step's own action leads; the log is the link under it (#9110).
    action: setup ?? diagnostics,
    link: setup ? diagnostics : undefined,
    quiet,
  });
}

/** {@link reportAgentUpdateFailure} for a rejected update call. */
export function reportAgentUpdateError(
  err: unknown,
  context: AgentUpdateFailureContext,
  options: AgentUpdateFailureOptions
): AgentUpdateFailureKind {
  const kind = agentUpdateFailureKind(err);
  reportAgentUpdateFailure(kind, { ...context, reason: backendErrorMessage(err) }, options);
  return kind;
}
