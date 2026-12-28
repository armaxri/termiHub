import { Callout } from "@/components/ui";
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

/** A notice about the previous answer (it was rejected), announced as an alert. */
export function PromptNotice({ text, testId }: { text: string; testId: string }) {
  return (
    <Callout tone="warning" role="alert" data-testid={testId}>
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
