import { BreakableToken, ConfirmDialog, DetailsList, DetailsRow } from "@/components/ui";
import { answerTerminalLinkConfirm, useTerminalLinkConfirmStore } from "./terminalLinks";
import "./TerminalLinkConfirmDialog.css";

/**
 * "Open this link?" for a terminal link whose visible text is not where it
 * goes (#7759). It shows both the text and the real target, so a link
 * labelled `https://github.com/...` cannot quietly open another site. Mounted
 * once in the app; `requestTerminalLinkConfirm` opens it.
 */
export function TerminalLinkConfirmDialog() {
  const pending = useTerminalLinkConfirmStore((s) => s.pending);

  return (
    <ConfirmDialog
      open={pending !== null}
      title="Open link?"
      variant="warn"
      message="The link text in the terminal does not match where the link goes."
      confirmLabel="Open link"
      confirmVariant="primary"
      testIdBase="terminal-link-confirm"
      onConfirm={() => answerTerminalLinkConfirm(true)}
      onCancel={() => answerTerminalLinkConfirm(false)}
    >
      {pending && (
        <DetailsList className="terminal-link-confirm__details">
          <DetailsRow label="Link text" mono data-testid="terminal-link-confirm-text">
            <BreakableToken text={pending.text || "(empty)"} />
          </DetailsRow>
          <DetailsRow label="Opens" mono data-testid="terminal-link-confirm-target">
            <BreakableToken text={pending.uri} />
          </DetailsRow>
        </DetailsList>
      )}
    </ConfirmDialog>
  );
}
