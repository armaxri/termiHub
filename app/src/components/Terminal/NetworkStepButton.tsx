import {} from "lucide-react";
import { networkToolIcon } from "@/components/NetworkTools/networkToolIcon";

import { Button } from "@/components/ui/Button";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import type { RunLocation } from "@/types/tunnel";
import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";
import { networkToolStepFor } from "@/utils/networkToolActions";

/** Props for {@link NetworkStepButton}. */
export interface NetworkStepButtonProps {
  /** Why the connect failed. */
  errorKind: ConnectionErrorKind;
  /** The host the connect aimed at; without one there is nothing to check. */
  host?: string;
  /** The saved connection the failed connect came from, when known. */
  connectionId?: string;
  /** The button's `data-testid`. */
  testId: string;
  /**
   * Where the tool runs (#6878): the agent an agent session connected from.
   * Absent: the tool's "Run on" choice.
   */
  runLocation?: RunLocation;
}

/**
 * The next step after a connect to a host that is not there (#6833): **Ping
 * host** for an unreachable host or a timeout, **Look up host** for a name that
 * does not resolve. It opens that network tool prefilled with the host, under
 * the tool tabs' reuse rules (#6832). Renders nothing for any other failure.
 * An agent session's step runs on its agent (#6878), since that is the
 * network path the session took.
 */
export function NetworkStepButton({
  errorKind,
  host,
  connectionId,
  testId,
  runLocation,
}: NetworkStepButtonProps) {
  const openNetworkDiagnosticTab = useAppStore((s) => s.openNetworkDiagnosticTab);
  const step = networkToolStepFor(errorKind);
  const target = host?.trim();
  if (!step || !target) return null;
  // The tool's own glyph, as on its tab and its quick action (#8177).
  const Icon = networkToolIcon(step.tool);
  return (
    <Button
      size="sm"
      variant="secondary"
      icon={<Icon size={ICON_SIZE.sm} />}
      onClick={() =>
        runLocation
          ? openNetworkDiagnosticTab(step.tool, target, connectionId, undefined, runLocation)
          : openNetworkDiagnosticTab(step.tool, target, connectionId)
      }
      data-testid={testId}
    >
      {step.label}
    </Button>
  );
}
