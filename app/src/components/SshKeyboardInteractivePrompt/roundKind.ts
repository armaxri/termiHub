import type { SshKeyboardInteractivePromptPayload } from "@/types/sshKeyboardInteractive";

/**
 * How a keyboard-interactive round relates to the one before it (#8843):
 * `first` for round 1, `retry` when the server asks the same questions again
 * (the last answer was rejected), `step` when it asks new ones.
 */
export type RoundKind = "first" | "retry" | "step";

/** One exchange per connect: the same owner, agent and `user@host:port`. */
function exchangeKey(p: SshKeyboardInteractivePromptPayload): string {
  return [p.owner ?? "", p.via ?? "", `${p.username}@${p.host}:${p.port}`].join("|");
}

/** The questions of a round, compared by their text and echo flag. */
function questions(p: SshKeyboardInteractivePromptPayload): string {
  return JSON.stringify(p.prompts.map((q) => [q.prompt, q.echo]));
}

/**
 * Classifies each round as it arrives. Rounds of one exchange arrive one after
 * another (the next only once the last is answered), so the previous round of
 * the same exchange is the one remembered here.
 */
export function createRoundTracker(): (p: SshKeyboardInteractivePromptPayload) => RoundKind {
  const previous = new Map<string, string>();
  return (p) => {
    const key = exchangeKey(p);
    const asked = questions(p);
    const before = previous.get(key);
    previous.set(key, asked);
    if (p.round <= 1) return "first";
    return before === asked ? "retry" : "step";
  };
}
