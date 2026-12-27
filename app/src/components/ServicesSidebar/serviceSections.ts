import { useCallback, useMemo } from "react";
import { useSidebarSections } from "@/components/Sidebar/sidebarSections";
import { agentGroupId, agentOfGroupId } from "@/utils/serviceRows";

/** Prefix of a Services group's id in the sidebar sections store. */
const GROUP_SECTION = "services.group.";
/** Prefix of an offline agent's section in the sidebar sections store (#9279). */
const AGENT_SECTION = "services.agent.";

/** The sidebar sections key of a Services group or agent section, by its row id. */
function serviceSectionKey(id: string): string {
  const agentId = agentOfGroupId(id);
  return agentId === undefined ? `${GROUP_SECTION}${id}` : `${AGENT_SECTION}${agentId}`;
}

/** The row id of a sidebar sections key of Services, else none. */
function serviceGroupIdOf(key: string): string | undefined {
  if (key.startsWith(GROUP_SECTION)) return key.slice(GROUP_SECTION.length);
  if (key.startsWith(AGENT_SECTION)) return agentGroupId(key.slice(AGENT_SECTION.length));
  return undefined;
}

/** Which Services groups and offline agent sections are closed, and their toggle. */
export function useServiceGroupSections() {
  // Which groups and agent sections are closed lives in the one sidebar
  // sections store (#7904, #9279).
  const choices = useSidebarSections((s) => s.choices);
  const setSectionOpen = useSidebarSections((s) => s.setOpen);
  const closed = useMemo(
    () =>
      new Set(
        Object.entries(choices).flatMap(([key, choice]) => {
          const id = choice.open ? undefined : serviceGroupIdOf(key);
          return id === undefined ? [] : [id];
        })
      ),
    [choices]
  );
  const toggleGroup = useCallback(
    (id: string) => setSectionOpen(serviceSectionKey(id), closed.has(id)),
    [closed, setSectionOpen]
  );
  return { closed, toggleGroup };
}
