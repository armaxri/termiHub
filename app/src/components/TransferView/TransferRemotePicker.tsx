import { useMemo, useState } from "react";
import { Combobox, type ComboboxOption } from "@/components/ui";
import { TabConnectionIcon } from "@/components/Terminal/TabConnectionIcon";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { SavedConnection } from "@/types/connection";
import type { TabContent } from "@/types/terminal";
import { connectionConfigHost } from "@/utils/connectionConfigFields";
import { ConnectionIcon } from "@/utils/connectionIcons";
import { connectionMatchesQuery } from "@/utils/connectionSearch";
import { textFieldsMatchQuery } from "@/utils/searchMatching";
import type { TransferRemoteOption } from "@/utils/transferViewRemotes";

/** The picker's group of open tabs. */
export const OPEN_GROUP = "Open";
/** The picker's group of saved connections that are not open. */
export const SAVED_GROUP = "Saved";

const TAB_PREFIX = "tab:";
const SAVED_PREFIX = "saved:";

/** Props for {@link TransferRemotePicker}. */
export interface TransferRemotePickerProps {
  /** The open tabs the pane can pair with. */
  options: readonly TransferRemoteOption[];
  /** The saved connections the pane can connect and browse, none of them open. */
  saved: readonly SavedConnection[];
  /** The paired remote's tab, or `null`. */
  value: string | null;
  /** Pair with an open tab. */
  onChange: (tabId: string) => void;
  /** Connect a saved connection and pair with it once it is up (#9744). */
  onConnect: (connection: SavedConnection) => void;
  /** The open tabs, for each option's connection icon. */
  tabContent: Readonly<Record<string, TabContent>>;
}

/**
 * The remote pane's **Remote connection** picker (#9290, #9744), on the shared
 * searchable {@link Combobox}. Two groups: **Open**, each tab the pane can pair
 * with, by its tab-strip title (twins read `web-01` and `web-01 (2)`) with
 * whose files it browses on a second line, a remote desktop by its file
 * route; and **Saved**, each file-capable saved connection that is not open,
 * which picking connects. Typing narrows both groups: a tab by its title or
 * account, a saved connection by name, description or host as the sidebar
 * searches.
 */
export function TransferRemotePicker({
  options,
  saved,
  value,
  onChange,
  onConnect,
  tabContent,
}: TransferRemotePickerProps) {
  // The typed search; `null` shows the paired tab's name.
  const [query, setQuery] = useState<string | null>(null);

  const { items, labels, matchers } = useMemo(() => {
    const items: ComboboxOption[] = [];
    const labels = new Map<string, string>();
    const matchers = new Map<string, (q: string) => boolean>();
    for (const o of options) {
      const key = TAB_PREFIX + o.tabId;
      const tab = tabContent[o.tabId];
      items.push({
        value: key,
        label: o.title,
        description: o.hint ?? undefined,
        group: OPEN_GROUP,
        icon: tab ? <TabConnectionIcon tab={tab} size={ICON_SIZE.sm} /> : undefined,
      });
      labels.set(key, o.title);
      matchers.set(key, (q) => textFieldsMatchQuery([o.title, o.hint ?? ""], q));
    }
    for (const c of saved) {
      const key = SAVED_PREFIX + c.id;
      items.push({
        value: key,
        label: c.name,
        description: connectionConfigHost(c.config) || undefined,
        group: SAVED_GROUP,
        icon: (
          <ConnectionIcon
            config={c.config}
            customIcon={c.icon}
            iconColor={c.iconColor}
            iconEmoji={c.iconEmoji}
            size={ICON_SIZE.sm}
          />
        ),
      });
      labels.set(key, c.name);
      matchers.set(key, (q) => connectionMatchesQuery(c, q));
    }
    return { items, labels, matchers };
  }, [options, saved, tabContent]);

  const pick = (next: string) => {
    if (next.startsWith(TAB_PREFIX) && labels.has(next)) {
      setQuery(null);
      onChange(next.slice(TAB_PREFIX.length));
      return;
    }
    if (next.startsWith(SAVED_PREFIX) && labels.has(next)) {
      setQuery(null);
      const connection = saved.find((c) => SAVED_PREFIX + c.id === next);
      if (connection) onConnect(connection);
      return;
    }
    // Typed text: it narrows the list, and empty shows the paired tab again.
    setQuery(next === "" ? null : next);
  };

  const selected = value ? TAB_PREFIX + value : "";
  return (
    // Leaving the field drops a search that picked nothing, so it names the
    // paired tab again.
    <div className="transfer-view__remote-picker" onBlur={() => setQuery(null)}>
      <Combobox
        value={query ?? selected}
        onChange={pick}
        options={items}
        format={(v) => labels.get(v) ?? v}
        filter={(option, q) => matchers.get(option.value)?.(q.trim()) ?? false}
        placeholder={items.length > 0 ? "Choose a connection" : "No connection to browse"}
        disabled={items.length === 0}
        toggleLabel="Show remote connections"
        aria-label="Remote connection"
        data-testid="transfer-view-remote-picker"
      />
    </div>
  );
}
