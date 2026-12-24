import { RefreshCw } from "lucide-react";
import { Button, Spinner } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";

interface CheckForUpdatesButtonProps {
  /** Test id, kept per screen for the system tests. */
  "data-testid": string;
  /** Runs after the check starts, e.g. to show the Updates view with its result. */
  onStarted?: () => void;
}

/**
 * The one manual update check (#8409): About and Updates show this same button
 * with the same label, look and handler.
 */
export function CheckForUpdatesButton({
  "data-testid": testId,
  onStarted,
}: CheckForUpdatesButtonProps) {
  const isChecking = useAppStore((s) => s.updateCheckState === "checking");
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);

  const handleClick = () => {
    const check = checkForUpdates(true);
    onStarted?.();
    return check;
  };

  return (
    <Button
      variant="secondary"
      size="sm"
      icon={isChecking ? <Spinner size="xs" label={null} /> : <RefreshCw size={ICON_SIZE.xs} />}
      onClick={handleClick}
      disabled={isChecking}
      data-testid={testId}
    >
      {isChecking ? "Checking…" : "Check for updates"}
    </Button>
  );
}
