import { Monitor } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import type { FileBrowserHost } from "@/utils/fileBrowserHost";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { TruncatedText } from "@/components/ui/TruncatedText";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";
import "./FileBrowserHostLabel.css";

/** Props for {@link FileBrowserHostLabel}. */
export interface FileBrowserHostLabelProps {
  /** Whose filesystem is browsed; nothing renders when it is unknown. */
  host: FileBrowserHost | null;
}

/**
 * The file browser's "whose filesystem is this" line (#5623): a distinct icon
 * for this computer vs. a remote host, plus the host's name. At narrow widths
 * the name loses its middle, never its end (#6413), and a cut name names
 * itself in full in the shared tooltip (#9874), not a native title.
 */
export function FileBrowserHostLabel({ host }: FileBrowserHostLabelProps) {
  if (!host) return null;
  const Icon = host.kind === "local" ? Monitor : MEANING_ICONS.host;
  return (
    <div
      className={`file-browser-host file-browser-host--${host.kind}`}
      data-testid="file-browser-host"
      data-host-kind={host.kind}
    >
      <Icon size={ICON_SIZE.xs} className="file-browser-host__icon" aria-hidden="true" />
      <TruncatedText
        className="file-browser-host__label"
        keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}
        side="bottom"
      >
        {host.label}
      </TruncatedText>
    </div>
  );
}
