import { Select, SelectItem } from "@/components/ui";
import { TabConnectionIcon } from "@/components/Terminal/TabConnectionIcon";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { TabContent } from "@/types/terminal";
import type { TransferRemoteOption } from "@/utils/transferViewRemotes";

/** Props for {@link TransferRemotePicker}. */
export interface TransferRemotePickerProps {
  /** The remotes the pane can pair with. */
  options: readonly TransferRemoteOption[];
  /** The paired remote's tab, or `null`. */
  value: string | null;
  onChange: (tabId: string) => void;
  /** The open tabs, for each option's connection icon. */
  tabContent: Readonly<Record<string, TabContent>>;
}

/**
 * The remote pane's **Remote connection** picker (#9290). Each option shows
 * the tab's connection icon and its tab-strip title, so twins read
 * `web-01` and `web-01 (2)`, with whose files it browses on a second line.
 * A remote desktop is listed by its file route.
 */
export function TransferRemotePicker({
  options,
  value,
  onChange,
  tabContent,
}: TransferRemotePickerProps) {
  return (
    <Select
      value={value ?? undefined}
      onChange={onChange}
      placeholder={options.length > 0 ? "Choose a connection" : "No remote connection open"}
      disabled={options.length === 0}
      aria-label="Remote connection"
      data-testid="transfer-view-remote-picker"
    >
      {options.map((o) => {
        const tab = tabContent[o.tabId];
        return (
          <SelectItem
            key={o.tabId}
            value={o.tabId}
            description={o.hint ?? undefined}
            data-testid={`transfer-view-remote-option-${o.tabId}`}
          >
            <span className="transfer-view__remote-option">
              {tab && <TabConnectionIcon tab={tab} size={ICON_SIZE.sm} />}
              <span>{o.title}</span>
            </span>
          </SelectItem>
        );
      })}
    </Select>
  );
}
