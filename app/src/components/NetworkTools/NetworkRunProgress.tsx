import { Progress } from "@/components/ui";
import type { RunProgress } from "./runProgress";

interface NetworkRunProgressProps {
  /** The run's progress; an unknown total draws the indeterminate sweep. */
  progress: RunProgress;
  /** What is progressing, for screen readers, e.g. "Ping sweep progress". */
  label: string;
  /**
   * Fill towards the total. Off for a limit the run may stop short of (a
   * traceroute ends at its target, usually well before the hop limit).
   */
  determinate?: boolean;
  "data-testid"?: string;
}

/**
 * The bar above a running network tool's results (#9210): the one shared
 * progress look of the ping sweep, port check and traceroute.
 */
export function NetworkRunProgress({
  progress,
  label,
  determinate = true,
  "data-testid": testId,
}: NetworkRunProgressProps) {
  const known = determinate && progress.total != null && progress.total > 0;
  return (
    <Progress
      value={progress.done}
      max={known ? (progress.total ?? 0) : 0}
      indeterminate={!known}
      label={label}
      data-testid={testId}
    />
  );
}
