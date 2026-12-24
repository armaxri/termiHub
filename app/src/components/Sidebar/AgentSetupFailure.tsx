import { forwardRef } from "react";
import { Pencil } from "lucide-react";
import { Button, Disclosure, PaneNotice } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { ConnectFailureActions } from "@/components/Terminal/ConnectFailure";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { t } from "@/i18n/catalog";
import type { SetupFailureView } from "./agentSetupProgress";

/** Props for {@link AgentSetupFailure}. */
export interface AgentSetupFailureProps {
  failure: SetupFailureView;
  /** The root's test id; the title, hint and details take it as their prefix. */
  testId: string;
  /**
   * Try the failed step again; omitted hides Retry, for a failure whose retry
   * is the dialog's own primary button.
   */
  onRetry?: () => void;
  /** Open the agent's editor: shown for a rejected sign-in. */
  onEditAgent?: () => void;
  /** Put the cursor in the install path: shown for a host that refused the write. */
  onChangeInstallPath?: () => void;
}

/**
 * A setup failure (#6647, #8519): the shared inline failure notice with the
 * failure octagon, the plain kind as its heading and the one next step under
 * it, the raw backend text behind Details. The step that fixes it is a button
 * beside it: Retry (with the retry glyph), **Edit agent…** for a rejected
 * sign-in, **Change install path** for a host that refused the write.
 */
export const AgentSetupFailure = forwardRef<HTMLDivElement, AgentSetupFailureProps>(
  function AgentSetupFailure({ failure, testId, onRetry, onEditAgent, onChangeInstallPath }, ref) {
    const editAgent = failure.kind === "signInRejected" ? onEditAgent : undefined;
    const changePath = failure.kind === "noWriteAccess" ? onChangeInstallPath : undefined;
    const hasActions = Boolean(onRetry || editAgent || changePath);
    return (
      <div ref={ref} className="agent-setup-dialog__failure" role="alert" data-testid={testId}>
        <PaneNotice
          placement="inline"
          tone="error"
          icon={
            <MEANING_ICONS.failure className={MEANING_TONE_CLASS.failure} data-icon="failure" />
          }
          heading={<span data-testid={`${testId}-title`}>{failure.title}</span>}
          subheading={<span data-testid={`${testId}-hint`}>{failure.nextStep}</span>}
          actions={
            hasActions ? (
              <ConnectFailureActions
                onRetry={onRetry}
                onEdit={editAgent}
                editLabel={t("agentSetup.failure.editAgent")}
                afterRetry={
                  changePath && (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Pencil size={ICON_SIZE.sm} />}
                      onClick={changePath}
                      data-testid={`${testId}-change-path`}
                    >
                      {t("agentSetup.failure.changePath")}
                    </Button>
                  )
                }
                testIds={{ retry: `${testId}-retry`, edit: `${testId}-edit-agent` }}
              />
            ) : undefined
          }
        >
          {failure.details && (
            <Disclosure className="agent-setup-dialog__failure-details" summary="Details">
              <pre data-testid={`${testId}-details`}>{failure.details}</pre>
            </Disclosure>
          )}
        </PaneNotice>
      </div>
    );
  }
);
