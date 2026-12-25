import type { ReactNode } from "react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { PaneNotice, Spinner } from "@/components/ui";
import { Button } from "@/components/ui/Button";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";

/** Props of {@link AgentOfflineNotice}. */
interface AgentOfflineNoticeProps {
  /** `disconnected`: offline, with Connect agent. `connecting`: on its way. */
  state: "disconnected" | "connecting";
  /** The agent's state, in a few words ("lab is offline."). */
  heading: string;
  /** Why it matters here and what happens next. */
  reason: ReactNode;
  /** Id of the reason line, for a control it explains (`aria-describedby`). */
  reasonId?: string;
  /** Connects the agent; the notice's primary action while it is offline. */
  onConnect: () => void;
  /** The root's test id. */
  testId?: string;
  /** The heading's test id. */
  headingTestId?: string;
  /** The Connect agent button's test id. */
  connectTestId?: string;
}

/**
 * The one "this agent is not connected" notice (#8337, #8518): an offline agent
 * is a warning, the triangle on amber, with **Connect agent** as the primary
 * action; a connecting one is busy, the spinner on neutral. A network tool's
 * Run on and the agent editor's Default shell both render it, so the two never
 * drift apart.
 */
export function AgentOfflineNotice({
  state,
  heading,
  reason,
  reasonId,
  onConnect,
  testId,
  headingTestId,
  connectTestId,
}: AgentOfflineNoticeProps) {
  const offline = state === "disconnected";
  return (
    <PaneNotice
      placement="inline"
      tone={offline ? "warning" : "neutral"}
      iconTone={offline ? "warning" : "accent"}
      icon={
        offline ? (
          <MEANING_ICONS.warning className={MEANING_TONE_CLASS.warning} data-icon="warning" />
        ) : (
          <Spinner size="sm" label={null} />
        )
      }
      heading={
        <span role="status" data-testid={headingTestId}>
          {heading}
        </span>
      }
      subheading={<span id={reasonId}>{reason}</span>}
      actions={
        offline ? (
          <Button
            size="sm"
            variant="primary"
            icon={<MEANING_ICONS.connect size={ICON_SIZE.sm} />}
            onClick={onConnect}
            data-testid={connectTestId}
          >
            {t("service.next.connectAgent")}
          </Button>
        ) : undefined
      }
      data-testid={testId}
      variant={state}
    />
  );
}
