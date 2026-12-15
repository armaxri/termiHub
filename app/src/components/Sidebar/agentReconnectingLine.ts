/**
 * The line an expanded agent shows while it reconnects (#7125).
 *
 * The cause of the drop, when the backend gave one, comes first, in the shared
 * connection-error wording: a timeout reads "Connection timed out —
 * reconnecting…" as on a terminal tab, another classified failure takes its
 * heading, and anything else its own message. Without a cause the line is the
 * plain "Reconnecting…".
 */
import { t } from "@/i18n/catalog";
import { classifyAgentError } from "@/utils/classifyAgentError";
import { reconnectingHeadingWithCause } from "@/utils/connectionStateCopy";

/** The reconnecting line for an agent whose reconnect has `cause` (or none). */
export function agentReconnectingLine(cause?: string | null): string {
  if (!cause?.trim()) return reconnectingHeadingWithCause(null);
  const classified = classifyAgentError(cause);
  if (classified.category === "timeout") return t("drop.heading.timeout");
  if (classified.category === "unknown") return reconnectingHeadingWithCause(classified.rawError);
  return reconnectingHeadingWithCause(classified.title);
}
