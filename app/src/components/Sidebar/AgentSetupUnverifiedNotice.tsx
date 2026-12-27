import { useEffect, useRef } from "react";
import { Callout, Checkbox } from "@/components/ui";

/** Props for {@link AgentSetupUnverifiedNotice}. */
export interface AgentSetupUnverifiedNoticeProps {
  /** The user confirmed installing the unverified local binary. */
  allowUnverified: boolean;
  onAllowUnverifiedChange: (allow: boolean) => void;
}

/**
 * The local-file source's warning (#7672): no termiHub key verified the file,
 * so it is installed only after an explicit confirmation. It scrolls itself
 * into view when it appears, so its checkbox, which the setup waits on, is
 * never left below the fold of a small window (#8519).
 */
export function AgentSetupUnverifiedNotice({
  allowUnverified,
  onAllowUnverifiedChange,
}: AgentSetupUnverifiedNoticeProps) {
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => {
    rootRef.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  return (
    <Callout
      ref={rootRef}
      tone="warning"
      title="This binary is not verified by termiHub"
      data-testid="agent-setup-local-unverified"
    >
      <p>
        termiHub checks only that it is built for this host. It runs on the host with your
        account&apos;s rights, so install only a file you built or trust.
      </p>
      <div className="agent-setup-dialog__checkbox-row">
        <Checkbox
          id="agent-setup-allow-unverified"
          checked={allowUnverified}
          onCheckedChange={onAllowUnverifiedChange}
          data-testid="agent-setup-allow-unverified"
        />
        <label htmlFor="agent-setup-allow-unverified">
          Install this unverified binary: I trust where it came from
        </label>
      </div>
    </Callout>
  );
}
