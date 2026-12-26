import { Infinity as InfinityIcon } from "lucide-react";
import { getComposedLayout, useAppStore } from "@/store/appStore";
import type { PersistentRunState } from "@/types/connection";
import { Spinner } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { failureGlyph } from "@/components/Sidebar/wordMark";
import { TreeRowMark, type TreeRowMarkTone } from "@/components/Sidebar/TreeListRow";
import { persistentRunStateLabel } from "@/utils/statusLabel";
import {
  formatAttachedTabsTooltip,
  persistentAttachedTabTitles,
} from "@/utils/persistentTabTitles";

/** What a background session survives (#2086): the mark's tooltip says it. */
const SURVIVES = "It lives on the agent and survives closing termiHub and restarting this machine.";

/** How a background session's run state shows in its mark. */
interface BackgroundSessionMarkLook {
  tone: TreeRowMarkTone;
  icon: "infinity" | "spinner" | "error";
}

/**
 * The mark's look for a run state, as the other lists show theirs (#8148): a
 * spinner while it starts or stops, a warning when it failed, else the ∞ at
 * mark size, in the shared running green (#8164) while it runs and muted
 * while it is stopped, so the two read apart at rest.
 */
function backgroundSessionMarkLook(runState: PersistentRunState | null): BackgroundSessionMarkLook {
  switch (runState) {
    case "running":
    case "attached":
      return { tone: "success", icon: "infinity" };
    case "starting":
    case "stopping":
      return { tone: "strong", icon: "spinner" };
    case "error":
      return { tone: "error", icon: "error" };
    default:
      return { tone: "muted", icon: "infinity" };
  }
}

/** Props of {@link BackgroundSessionMark}. */
export interface BackgroundSessionMarkProps {
  /** The session's run state, or `null` when it never started. */
  runState: PersistentRunState | null;
  /** Its store key, `agentId:defId`. */
  sessionKey: string;
  /** Test hook. */
  testId: string;
}

/**
 * A background session row's one mark after its name (#8148): what it is (a
 * background session, the ∞) and its run state in one {@link TreeRowMark},
 * no leading dot and no glyph of its own. Its tooltip names the state, what
 * the session survives and, attached in more than one tab, those tabs (#1930).
 */
export function BackgroundSessionMark({
  runState,
  sessionKey,
  testId,
}: BackgroundSessionMarkProps) {
  const attachedCount = useAppStore(
    (s) => s.persistentSessions[sessionKey]?.attachedTabIds.length ?? 0
  );
  const manyTabs = runState === "attached" && attachedCount > 1;
  // A primitive string, so the row does not re-render on unrelated changes.
  const tabsLine = useAppStore((s) =>
    manyTabs
      ? formatAttachedTabsTooltip(
          persistentAttachedTabTitles(
            { tabGroups: getComposedLayout(s).tabGroups, persistentSessions: s.persistentSessions },
            sessionKey
          )
        )
      : ""
  );
  const text = [`Background session: ${persistentRunStateLabel(runState)}. ${SURVIVES}`, tabsLine]
    .filter(Boolean)
    .join("\n");
  return (
    <BackgroundRunMark
      runState={runState}
      text={text}
      testId={testId}
      dataAttributes={{ "data-attached-tabs": manyTabs ? String(attachedCount) : undefined }}
    />
  );
}

/** Props of {@link BackgroundRunMark}. */
export interface BackgroundRunMarkProps {
  /** The session's run state, or `null` when it never started. */
  runState: PersistentRunState | null;
  /** Its tooltip and accessible name. */
  text: string;
  /** Test hook. */
  testId?: string;
  /** Extra data attributes for the mark. */
  dataAttributes?: Record<`data-${string}`, string | undefined>;
}

/**
 * The mark of a session that lives on the agent (#8148): the ∞ in its run
 * state's tone. {@link BackgroundSessionMark} draws it on a background
 * session's row, and the Running sessions dialog draws it for a session no
 * termiHub shows (#9172), so one session reads the same in both lists.
 */
export function BackgroundRunMark({
  runState,
  text,
  testId,
  dataAttributes,
}: BackgroundRunMarkProps) {
  const look = backgroundSessionMarkLook(runState);
  return (
    <TreeRowMark
      text={text}
      tone={look.tone}
      testId={testId}
      dataAttributes={{ "data-run-state": runState ?? "stopped", ...dataAttributes }}
    >
      {look.icon === "spinner" ? (
        <Spinner size={ICON_SIZE.xs} label={null} />
      ) : look.icon === "error" ? (
        failureGlyph()
      ) : (
        <InfinityIcon size={ICON_SIZE.xs} aria-hidden="true" data-icon="infinity" />
      )}
    </TreeRowMark>
  );
}
