import { TruncatedText } from "@/components/ui";
import { pathTailStart } from "./agentSetupPathCut";

/** Props for {@link AgentSetupUrl}. */
export interface AgentSetupUrlProps {
  /** The download URL. */
  url: string;
}

/**
 * The URL a binary source downloads from, on one line: its file name stays
 * whole and its middle is cut, with the full URL in a tooltip (#6721).
 */
export function AgentSetupUrl({ url }: AgentSetupUrlProps) {
  return (
    <div className="agent-setup-dialog__url" data-testid="agent-setup-url">
      <TruncatedText tailStart={pathTailStart(url)} side="bottom">
        {url}
      </TruncatedText>
    </div>
  );
}
