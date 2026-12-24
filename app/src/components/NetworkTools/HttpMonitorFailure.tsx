import { useEffect, useRef } from "react";
import { Button, Disclosure } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { t, type MessageId } from "@/i18n/catalog";
import { NetworkFailureNotice } from "./NetworkFailureNotice";
import { classifyNetworkError, invalidInputReason, type NetworkErrorKind } from "./networkErrors";

/** The monitor action that failed (#8434): each names itself in the heading. */
export type HttpMonitorAction = "create" | "save" | "start" | "stop" | "pause" | "resume";

/** A failed monitor action: what failed, the backend's words, and how to retry it. */
export interface HttpMonitorFailureState {
  action: HttpMonitorAction;
  /** The raw backend text (any machine marker stripped). */
  message: string;
  /** The failure's machine slug, when the backend sent one. */
  code?: string;
  /** Run the same action again. */
  retry: () => Promise<void>;
}

const HEADING: Record<HttpMonitorAction, MessageId> = {
  create: "monitor.failed.create",
  save: "monitor.failed.save",
  start: "monitor.failed.start",
  stop: "monitor.failed.stop",
  pause: "monitor.failed.pause",
  resume: "monitor.failed.resume",
};

const TEXT: Partial<Record<NetworkErrorKind, MessageId>> = {
  dns: "monitor.failed.dns",
  timeout: "monitor.failed.timeout",
  unreachable: "monitor.failed.unreachable",
  permission: "monitor.failed.permission",
};

/** Actions that send the form's URL, so a bad URL is the thing to fix. */
const SENDS_URL: ReadonlySet<HttpMonitorAction> = new Set(["create", "save"]);

/** The plain sentence a failure shows, or `null` when only the raw text says it. */
export function httpMonitorFailureText(kind: NetworkErrorKind, message: string): string | null {
  if (kind === "invalid") return invalidInputReason(message);
  const key = TEXT[kind];
  return key ? t(key) : null;
}

interface HttpMonitorFailureProps {
  failure: HttpMonitorFailureState;
}

/**
 * A failed HTTP monitor action (#8434), in the one failure look of the network
 * tools (`NetworkFailureNotice`, as `NetworkToolError`): a heading naming the
 * action, one plain sentence read with the tools' classifier, one next step
 * (Edit URL when the URL is the problem, else Retry the same action) and the
 * raw text behind "Details". An unrecognised failure shows its raw text in
 * place. The notice scrolls into view when it appears (with the form's actions
 * under it), so a failure below the fold of a small window is never missed.
 */
export function HttpMonitorFailure({ failure }: HttpMonitorFailureProps) {
  const { action, message, code, retry } = failure;
  const kind = classifyNetworkError(message, code);
  const text = httpMonitorFailureText(kind, message);
  const urlStep = SENDS_URL.has(action) && (kind === "dns" || kind === "invalid");
  const anchor = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const notice = anchor.current;
    notice?.scrollIntoView?.({ block: "nearest" });
    // Above the form's actions, the button to press again follows into view.
    const next = notice?.nextElementSibling;
    if (next?.classList.contains("network-panel__editor-actions"))
      next.scrollIntoView?.({ block: "nearest" });
  }, [failure]);

  const actions = urlStep ? (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => document.getElementById("http-monitor-url")?.focus()}
      data-testid="http-monitor-error-field"
    >
      {t("monitor.failed.editUrl")}
    </Button>
  ) : (
    <Button
      variant="secondary"
      size="sm"
      icon={<MEANING_ICONS.retry size={ICON_SIZE.sm} aria-hidden="true" />}
      errorToast={false}
      successFlash={false}
      onClick={retry}
      data-testid="http-monitor-error-retry"
    >
      {t("monitor.failed.retry")}
    </Button>
  );

  return (
    <NetworkFailureNotice
      rootRef={anchor}
      warning={kind === "permission"}
      heading={t(HEADING[action])}
      actions={actions}
      data-testid="http-monitor-error"
      data-action={action}
      data-kind={kind}
    >
      <p className="network-error__text">{text ?? message}</p>
      {text !== null && kind !== "invalid" && (
        <Disclosure
          className="network-error__details"
          data-testid="http-monitor-error-details"
          summary={t("monitor.failed.details")}
        >
          <code className="network-error__raw">{message}</code>
        </Disclosure>
      )}
    </NetworkFailureNotice>
  );
}
