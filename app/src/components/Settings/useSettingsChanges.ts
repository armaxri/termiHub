/**
 * What differs from its default in Settings (#8912): the settings and keyboard
 * shortcuts the Changed chip counts, and what "Reset this page" resets: the
 * page's settings, and on Keyboard its shortcuts too (#8985).
 */
import { useMemo } from "react";
import type { AppSettings } from "@/types/connection";
import { CHANGED_FILTER_WORDS, filterSettings, searchWords } from "./settingsRegistry";
import type { SettingsCategory } from "./settingsRegistry";
import {
  changedSettingIds,
  currentSettingDefaultContext,
  hasDocumentReset,
} from "./settingDefaultRules";
import { changedShortcutActions } from "./shortcutSearch";

/** The changes {@link useSettingsChanges} finds. */
export interface SettingsChanges {
  /** Registry ids whose setting differs from its default. */
  changedIds: ReadonlySet<string>;
  /** Changed settings rows plus changed shortcuts: the Changed chip's count. */
  count: number;
  /** The changed settings of `category` that "Reset this page" resets. */
  pageResetIds: string[];
  /**
   * The changed shortcut actions "Reset this page" also resets: all of them on the
   * Keyboard page (#8985), where they live, and none on every other page.
   */
  pageShortcutActions: string[];
}

/**
 * The changed settings and shortcuts. Shortcuts count as one each, like the
 * Keyboard page's "Reset to default"; settings count per row the "changed"
 * filter lists, so the chip's count matches what the filter shows.
 */
export function useSettingsChanges(
  settings: AppSettings,
  experimental: boolean,
  category: SettingsCategory,
  nativePluginsEnabled: boolean | undefined
): SettingsChanges {
  const changedIds = useMemo(
    () => changedSettingIds(settings, { ...currentSettingDefaultContext(), nativePluginsEnabled }),
    [settings, nativePluginsEnabled]
  );
  const rows = useMemo(
    () => filterSettings(CHANGED_FILTER_WORDS[0], { experimental, changedIds }),
    [experimental, changedIds]
  );
  const pageResetIds = useMemo(
    () =>
      Array.from(
        new Set(
          rows.filter((r) => r.category === category && hasDocumentReset(r.id)).map((r) => r.id)
        )
      ),
    [rows, category]
  );
  // Read on every render: the overrides live in the keybindings service, and
  // a shortcut edit saves the settings, which renders the panel again.
  const shortcutActions = changedShortcutActions("", { experimental }).map((s) => s.action);
  return {
    changedIds,
    count: rows.length + shortcutActions.length,
    pageResetIds,
    pageShortcutActions: category === "keyboard" ? shortcutActions : [],
  };
}

/** `query` with the "changed" filter turned on or off (#8912). */
export function withChangedFilter(query: string, on: boolean): string {
  const words = searchWords(query).filter((word) => !CHANGED_FILTER_WORDS.includes(word));
  return (on ? [...words, CHANGED_FILTER_WORDS[0]] : words).join(" ");
}
