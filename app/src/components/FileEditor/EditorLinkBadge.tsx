import { Badge, StatusDot, type BadgeTone } from "@/components/ui";

import { remoteLinkAttention, type RemoteLink } from "./remoteEditorSafety";

/** The badge tone of each attention tone: amber for a link coming back, red for a lost one. */
const LINK_BADGE_TONE = {
  notice: "warning",
  error: "danger",
} as const satisfies Record<NonNullable<ReturnType<typeof remoteLinkAttention>>["tone"], BadgeTone>;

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
    <Badge
      tone={LINK_BADGE_TONE[attention.tone]}
      icon={<StatusDot tone={attention.tone} size="sm" pulse={link === "reconnecting"} />}
      data-testid="file-editor-link-badge"
      data-link={link}
      role="status"
    >
      {attention.label}
    </Badge>
  );
}
