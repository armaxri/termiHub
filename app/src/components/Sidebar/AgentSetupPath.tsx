import { useState } from "react";
import { Input, Tooltip, TruncatedText } from "@/components/ui";
import { pathTailStart } from "./agentSetupPathCut";

/** Props for {@link AgentSetupPath}. */
export interface AgentSetupPathProps {
  /** The input's id, for its label. */
  id: string;
  /** The install path. */
  value: string;
  /** A new path typed by the user. */
  onChange: (value: string) => void;
  /** A fixed path (Windows) is shown, not edited. */
  readOnly: boolean;
  /** Test hook for the input. */
  "data-testid"?: string;
}

/**
 * The remote install path (#6721). At rest it shows the path cut in its
 * middle, so the file name stays in view, and names it in full on hover; while
 * focused it is the plain input, the whole path to edit.
 */
export function AgentSetupPath({
  id,
  value,
  onChange,
  readOnly,
  "data-testid": testId,
}: AgentSetupPathProps) {
  const [focused, setFocused] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const atRest = !focused && value !== "";
  // Always the same tree: a tooltip that came and went would remount the
  // input under the caret. It only opens at rest.
  return (
    <Tooltip content={value} side="bottom" open={tipOpen && atRest} onOpenChange={setTipOpen}>
      <div className={`agent-setup-path${atRest ? " agent-setup-path--at-rest" : ""}`}>
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          readOnly={readOnly}
          data-testid={testId}
        />
        {atRest && (
          // The input keeps the value for typing and screen readers; this is
          // only how it looks at rest.
          <span
            className="agent-setup-path__display"
            aria-hidden="true"
            data-testid={testId ? `${testId}-display` : undefined}
          >
            <TruncatedText tailStart={pathTailStart(value)} noTooltip>
              {value}
            </TruncatedText>
          </span>
        )}
      </div>
    </Tooltip>
  );
}
