import { Button, Disclosure } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import type { NetworkTool } from "@/types/terminal";
import { NETWORK_TOOL_ICON } from "./networkToolIcon";
import { classifyNetworkError, networkErrorCopy, type NetworkErrorStep } from "./networkErrors";

/** Props for {@link NetworkToolError}. */
export interface NetworkToolErrorProps {
  /** The raw backend error text. */
  error: string;
  /** The failure's machine slug, when the backend sent one (#6846). */
  code?: string | null;
  /** The tool that failed, which picks the wording and the next step. */
  tool: NetworkTool;
  /** The host the tool ran against, handed to the next-step tool. */
  host?: string;
}

const STEP_LABEL: Record<NetworkErrorStep, string> = {
  "dns-lookup": "Look up the name",
  traceroute: "Run traceroute",
};

/**
 * A network tool's failure (#6836): a heading, one sentence, at most one next
 * step (a sibling tool opened on the same host) and the raw text behind
 * "Details". An unrecognised failure shows its raw text in place instead.
 */
export function NetworkToolError({ error, code, tool, host }: NetworkToolErrorProps) {
  const openTool = useAppStore((s) => s.openNetworkDiagnosticTab);
  const kind = classifyNetworkError(error, code);
  const copy = networkErrorCopy(kind, tool);
  // An unrecognised failure shows the backend's own words in place.
  const other = kind === "other";
  const target = host?.trim();
  const step = copy.step && target ? copy.step : undefined;
  const StepIcon = step ? NETWORK_TOOL_ICON[step] : null;

  return (
    <div
      className="network-panel__error network-error"
      role="alert"
      data-testid={`${tool}-error`}
      data-kind={kind}
    >
      <p className="network-error__heading">{copy.heading}</p>
      <p className="network-error__text">{other ? error : copy.text}</p>
      {step && StepIcon && (
        <div className="network-error__actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<StepIcon size={ICON_SIZE.sm} aria-hidden="true" />}
            onClick={() => openTool(step, target)}
            data-testid={`${tool}-error-step`}
          >
            {STEP_LABEL[step]}
          </Button>
        </div>
      )}
      {!other && (
        <Disclosure
          className="network-error__details"
          data-testid={`${tool}-error-details`}
          summary="Details"
        >
          <code className="network-error__raw">{error}</code>
        </Disclosure>
      )}
    </div>
  );
}
