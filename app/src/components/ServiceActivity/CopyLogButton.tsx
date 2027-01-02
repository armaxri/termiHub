import { Copy } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button, toast } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";

/** Props of {@link CopyLogButton}. */
interface CopyLogButtonProps {
  /** The text to copy, built when clicked. */
  text: () => string;
  /** Nothing to copy: the button is off. */
  disabled?: boolean;
  /** The button's accessible name: "Copy requests". */
  ariaLabel: string;
  /** What the success toast says: "Copied 3 requests". */
  copied: string;
  /** What is copied: the failure toast's title names it. */
  log: "requests" | "events";
  testId: string;
}

/**
 * The Copy of a service's log (#10151): the file server's requests and every
 * service's "What happened" share it, one button, word, flash and toast.
 */
export function CopyLogButton({
  text,
  disabled,
  ariaLabel,
  copied,
  log,
  testId,
}: CopyLogButtonProps) {
  const handleCopy = async () => {
    try {
      await writeClipboard(text());
      // toast-policy: no-in-place-surface — the log is on the clipboard
      toast.success(copied);
    } catch (err) {
      toast.failure({
        title: log === "requests" ? "Couldn't copy the requests" : "Couldn't copy what happened",
        reason: err,
      });
    }
  };
  return (
    <Button
      variant="ghost"
      size="xs"
      icon={<Copy size={ICON_SIZE.xs} />}
      disabled={disabled}
      aria-label={ariaLabel}
      onClick={handleCopy}
      data-testid={testId}
    >
      {t("server.activity.copy")}
    </Button>
  );
}
