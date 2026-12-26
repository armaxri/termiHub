/**
 * Whether the Settings search would list anything for a query (#9223), for
 * a surface that sends its search on to Settings: the command palette offers
 * "Search settings for …" only when this holds, so it never leads to a page
 * that says "nothing" a second time.
 */
import { useMemo } from "react";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { isKeyQuery } from "@/components/KeyboardShortcuts/shortcutSearch";
import { isChangedFilterQuery, searchSettings } from "./settingsRegistry";
import { searchShortcutActions } from "./shortcutSearch";

/**
 * Whether the Settings search for `query` lists anything: a setting, a
 * shortcut by name, a key ("ctrl+k", offered on the Keyboard page) or the
 * "changed" filter. The same calls Settings' own search makes, so the two
 * cannot drift apart.
 */
export function settingsSearchFindsSomething(
  query: string,
  { experimental = false }: { experimental?: boolean } = {}
): boolean {
  if (query.trim() === "") return false;
  if (isChangedFilterQuery(query) || isKeyQuery(query)) return true;
  return (
    searchSettings(query, { experimental }).length > 0 ||
    searchShortcutActions(query, { experimental }).length > 0
  );
}

/**
 * {@link settingsSearchFindsSomething} under the experimental switch, as
 * Settings searches; `false` while `enabled` is off, without searching.
 */
export function useSettingsSearchFinds(query: string, enabled: boolean): boolean {
  const experimental = useExperimentalFeatures();
  return useMemo(
    () => enabled && settingsSearchFindsSomething(query, { experimental }),
    [enabled, query, experimental]
  );
}
