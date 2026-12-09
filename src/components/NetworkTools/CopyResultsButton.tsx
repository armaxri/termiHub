import { Copy } from "lucide-react";

import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import { copyNetworkText } from "./copyResults";

/** Props for {@link CopyResultsButton}. */
export interface CopyResultsButtonProps {
  /** Builds the text to copy, read at click time. */
  getText: () => string;
  /** No results yet: nothing to copy. */
  disabled: boolean;
  "data-testid": string;
}

/**
 * The Copy action beside a network tool's Export (#7087): copies the results
 * as plain text, then flashes success and confirms with a toast.
 */
export function CopyResultsButton({
  getText,
  disabled,
  "data-testid": testId,
}: CopyResultsButtonProps) {
  return (
    <Button
      variant="secondary"
      size="sm"
      icon={<Copy size={ICON_SIZE.sm} />}
      disabled={disabled}
      errorToast={false}
      onClick={() =>
        copyNetworkText(getText(), t("network.copy.results.done"), t("network.copy.results.failed"))
      }
      title={t("network.copy.tooltip")}
      data-testid={testId}
    >
      {t("network.copy.button")}
    </Button>
  );
}
