import { Button, Callout } from "@/components/ui";
import { tf } from "@/i18n/catalog";
import "./PasswordPrompt.css";

/**
 * The context lines a connect-time prompt shares (#8843): which connection it
 * is for, a notice about the previous answer, and how many more prompts wait.
 * The password / passphrase prompt and the SSH keyboard-interactive prompt
 * render these same pieces, so both dialogs look and read alike.
 */

/** "Connection: prod" on one truncating line, the full name in a tooltip. */
export function PromptConnectionLine({ name, testId }: { name: string; testId: string }) {
  return (
    <p className="password-prompt__connection" title={name} data-testid={testId}>
      {tf("passwordPrompt.connection", { name })}
    </p>
  );
}

/** A button under a notice that goes to the fix (#9754). */
export interface PromptNoticeButton {
  label: string;
  onClick: () => void;
  testId: string;
}

/**
 * A notice about why the prompt asks (the previous answer was rejected, the
 * store could not be read, the shared credential is gone), announced as an
 * alert. An `action` puts the one-click fix under it (#9754).
 */
export function PromptNotice({
  text,
  testId,
  action,
}: {
  text: string;
  testId: string;
  action?: PromptNoticeButton;
}) {
  return (
    <Callout
      tone="warning"
      role="alert"
      data-testid={testId}
      actions={
        action ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={action.onClick}
            data-testid={action.testId}
          >
            {action.label}
          </Button>
        ) : undefined
      }
    >
      {text}
    </Callout>
  );
}

/** "2 more prompts waiting" under the prompt's own text. */
export function PromptQueueLine({ text, testId }: { text: string; testId: string }) {
  return (
    <p className="password-prompt__queue" data-testid={testId}>
      {text}
    </p>
  );
}
