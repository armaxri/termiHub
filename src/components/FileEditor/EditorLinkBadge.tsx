import { StatusDot } from "@/components/ui";

import { remoteLinkAttention, type RemoteLink } from "./remoteEditorSafety";

/** Props for {@link EditorLinkBadge}. */
export interface EditorLinkBadgeProps {
  /** The link state of the tab's session. */
  link: RemoteLink;
}

/**
 * The toolbar badge for a remote editor tab whose session needs attention
 * (#7097): an amber "Reconnecting…" or a red "Connection failed" / "Session ended",
 * with the dot of the attention vocabulary. Renders nothing while the link is up.
 */
export function EditorLinkBadge({ link }: EditorLinkBadgeProps) {
  const attention = remoteLinkAttention(link);
  if (!attention) return null;
  return (
    <span
      className={`file-editor__remote-badge file-editor__link-badge file-editor__link-badge--${attention.tone}`}
      data-testid="file-editor-link-badge"
      data-link={link}
      role="status"
    >
      <StatusDot tone={attention.tone} size="sm" pulse={link === "reconnecting"} />
      {attention.label}
    </span>
  );
}
