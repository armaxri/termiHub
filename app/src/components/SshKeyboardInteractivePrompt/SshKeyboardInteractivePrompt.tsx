import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Field, Input, Modal, OffReasonNote, SecretField } from "@/components/ui";
import {
  onSshKeyboardInteractivePrompt,
  onSshKeyboardInteractivePromptClosed,
} from "@/services/events";
import { sshKeyboardInteractiveRespond } from "@/services/api";
import type { SshKeyboardInteractivePromptPayload } from "@/types/sshKeyboardInteractive";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { promptConnectionName } from "@/utils/promptOwner";
import { t, tf } from "@/i18n/catalog";
import { waitingPromptsText } from "@/components/PasswordPrompt/PasswordPrompt";
import {
  PromptConnectionLine,
  PromptNotice,
  PromptQueueLine,
} from "@/components/PasswordPrompt/PromptContext";
import { isTabOpen, promptOwnerTabId, subscribeToTabs } from "./promptOwnerTab";
import { createRoundTracker, type RoundKind } from "./roundKind";
import { ServerText } from "./ServerText";
import "./SshKeyboardInteractivePrompt.css";
import { isImeComposing } from "@/utils/imeComposition";

/** Server prompts usually end in ": " — drop that for the field label. */
function promptLabel(prompt: string, index: number): string {
  const trimmed = prompt.trim().replace(/:\s*$/, "");
  return trimmed || `Response ${index + 1}`;
}

/**
 * Global SSH keyboard-interactive dialog (#3371): answers OTP / 2FA
 * / PAM challenge prompts sent by an SSH server during authentication.
 *
 * The SSH auth exchange emits `ssh-keyboard-interactive-prompt` with the
 * server's name, instruction text and N prompts (each with an echo flag); this
 * dialog renders one field per prompt — masked when echo is off — and replies
 * with the answers (or `null` on Cancel) via `sshKeyboardInteractiveRespond`.
 * A prompt the backend stops awaiting (connect cancelled / timed out) arrives
 * as `ssh-keyboard-interactive-prompt-closed` and is dropped.
 *
 * Any SSH connect path (terminal, tunnel, SFTP, jump host, Test Connection)
 * can raise a prompt, so this mounts once at the app root and shows queued
 * prompts one at a time. Prompts of SSH connections a remote agent
 * authenticates (#3375) arrive the same way, with `via` naming the agent.
 *
 * A prompt carries the `connect_id` of the connect that raised it (`owner`).
 * Closing that tab cancels the connect and its prompt in the backend, which
 * closes the dialog (#3437); as a safety net, a prompt whose owning tab was
 * open when it arrived and has since been closed is also dropped here and
 * answered with `null`, so a stale dialog never outlives its tab.
 *
 * While a tab's own prompt is open, that tab's client-side connect deadline is
 * paused, and it resumes once the prompt is answered or closed (#5243).
 *
 * The server's free-form name and instructions are quoted under "The server
 * says:" (#8843), apart from termiHub's own title and lines, so a server can
 * never word its text to pass for termiHub asking. The dialog names the
 * connection and the prompts still waiting with the password prompt's own
 * pieces (`PromptContext`). A round that repeats the previous round's
 * questions says the last answer was rejected; a round with new questions
 * says which step it is. Enter in a filled field moves to the next empty field
 * and submits once every field is filled; while any field is empty, Continue
 * is off with a reason and Enter sends nothing (#9316).
 */
export function SshKeyboardInteractivePrompt() {
  const [queue, setQueue] = useState<SshKeyboardInteractivePromptPayload[]>([]);
  const [answers, setAnswers] = useState<string[]>([]);
  const current = queue[0] ?? null;
  const currentId = current?.prompt_id ?? null;
  const promptCount = current?.prompts.length ?? 0;
  // prompt_id → owning tab id, for prompts whose tab was open on arrival.
  const tabOwned = useRef(new Map<string, string>());
  // prompt_id → how its round relates to the previous one (#8843).
  const roundKinds = useRef(new Map<string, RoundKind>());
  const bodyRef = useRef<HTMLDivElement>(null);
  // The connection behind the prompt: its owning terminal tab's title, as the
  // host-key prompt resolves it (#5862), else the name the backend connect
  // gave it — a tunnel, SFTP browser, agent or Test has no tab (#8851).
  const tabConnectionName = useAppStore((s) =>
    promptConnectionName(current?.owner, collectLiveTabs(s))
  );
  const connectionName = tabConnectionName ?? (current?.connection_name?.trim() || undefined);
  const roundKind = currentId ? (roundKinds.current.get(currentId) ?? "first") : "first";

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];
    const keep = (fn: () => void) => {
      if (active) unlisteners.push(fn);
      else fn();
    };
    const owned = tabOwned.current;
    const kinds = roundKinds.current;
    const classify = createRoundTracker();
    void onSshKeyboardInteractivePrompt((payload) => {
      kinds.set(payload.prompt_id, classify(payload));
      const tabId = promptOwnerTabId(payload.owner);
      if (tabId && isTabOpen(tabId)) owned.set(payload.prompt_id, tabId);
      // The owning tab's connect deadline waits while the user answers (#5243).
      useAppStore.getState().pauseConnectDeadlineForPrompt(payload.prompt_id, payload.owner);
      setQueue((q) => [...q, payload]);
    }).then(keep);
    void onSshKeyboardInteractivePromptClosed(({ prompt_id }) => {
      owned.delete(prompt_id);
      kinds.delete(prompt_id);
      useAppStore.getState().resumeConnectDeadlineForPrompt(prompt_id);
      setQueue((q) => q.filter((p) => p.prompt_id !== prompt_id));
    }).then(keep);
    // Drop (and cancel) prompts whose owning tab was closed (#3437).
    const unsubscribeTabs = subscribeToTabs(() => {
      if (owned.size === 0) return;
      const gone = [...owned].filter(([, tabId]) => !isTabOpen(tabId)).map(([id]) => id);
      if (gone.length === 0) return;
      for (const id of gone) {
        owned.delete(id);
        useAppStore.getState().resumeConnectDeadlineForPrompt(id);
        void sshKeyboardInteractiveRespond(id, null);
      }
      setQueue((q) => q.filter((p) => !gone.includes(p.prompt_id)));
    });
    return () => {
      active = false;
      unsubscribeTabs();
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  // Fresh, empty answers for every new prompt — never carry a secret over.
  useEffect(() => {
    setAnswers(Array.from({ length: promptCount }, () => ""));
  }, [currentId, promptCount]);

  const reply = useCallback(
    (responses: string[] | null) => {
      if (!current) return;
      tabOwned.current.delete(current.prompt_id);
      roundKinds.current.delete(current.prompt_id);
      // Answered or cancelled: the connect's own deadline runs again (#5243).
      useAppStore.getState().resumeConnectDeadlineForPrompt(current.prompt_id);
      void sshKeyboardInteractiveRespond(current.prompt_id, responses);
      setAnswers([]);
      setQueue((q) => q.filter((p) => p.prompt_id !== current.prompt_id));
    },
    [current]
  );

  // An empty answer never goes out (#9316), the same rule as the password
  // prompt (#9018): the server would spend one of its sign-in attempts on it
  // (MaxAuthTries, fail2ban, a 2FA lockout). The protocol has no "optional"
  // flag per prompt (only `echo`), so every field of the round is required. A
  // round with no fields (instructions only) still continues: it has nothing
  // to answer.
  const unanswered = answers.length < promptCount || answers.some((a) => a === "");
  const handleSubmit = useCallback(() => {
    if (unanswered) return;
    reply(answers);
  }, [answers, reply, unanswered]);
  const handleCancel = useCallback(() => reply(null), [reply]);

  const setAnswer = useCallback((index: number, value: string) => {
    setAnswers((prev) => prev.map((a, i) => (i === index ? value : a)));
  }, []);

  // Enter in an empty field stays put; in a filled one it moves on to the
  // next empty field (later first, then earlier) and submits only once every
  // field is filled (#8843, #9316): a round never sends an empty answer.
  const handleKeyDown = useCallback(
    (index: number, e: React.KeyboardEvent) => {
      if (isImeComposing(e) || e.key !== "Enter") return;
      e.preventDefault();
      if (answers[index] === "") return;
      const later = answers.findIndex((a, i) => i > index && a === "");
      const next = later >= 0 ? later : answers.findIndex((a) => a === "");
      if (next < 0) {
        handleSubmit();
        return;
      }
      bodyRef.current
        ?.querySelector<HTMLInputElement>(`[data-testid="kbd-interactive-input-${next}"]`)
        ?.focus();
    },
    [answers, handleSubmit]
  );
  const waiting = Math.max(0, queue.length - 1);
  // Why Continue is off, said in the footer's shared reason line (#9319).
  // Continue is off while an answer is empty (#9316).
  const continueOffReason: string | null =
    current && unanswered ? t("kbdInteractive.emptyReason") : null;
  const continueReasonId = useId();

  return (
    <Modal
      open={current !== null}
      onOpenChange={(open) => {
        if (!open) handleCancel();
      }}
      title={t("kbdInteractive.title")}
      footer={
        <>
          <OffReasonNote
            reasons={[
              continueOffReason && {
                id: continueReasonId,
                text: continueOffReason,
                testId: "kbd-interactive-submit-reason",
              },
            ]}
          />
          <Button variant="secondary" onClick={handleCancel} data-testid="kbd-interactive-cancel">
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            disabledReasonId={continueOffReason ? continueReasonId : undefined}
            data-testid="kbd-interactive-submit"
          >
            Continue
          </Button>
        </>
      }
    >
      {current && (
        // One spacing container (#4710, #7910): the target line, the server's
        // instructions and the fields are separate blocks, so the first field's
        // label never reads as the end of the instruction sentence.
        <div
          ref={bodyRef}
          className="kbd-interactive-prompt__body"
          data-testid="kbd-interactive-body"
        >
          {connectionName && (
            <PromptConnectionLine name={connectionName} testId="kbd-interactive-connection" />
          )}
          <p className="kbd-interactive-prompt__target" data-testid="kbd-interactive-target">
            {`${current.username}@${current.host}:${current.port}`}
            {current.via && (
              <span className="kbd-interactive-prompt__via" data-testid="kbd-interactive-via">
                {` via agent ${current.via}`}
              </span>
            )}
          </p>
          {roundKind === "retry" && (
            <PromptNotice text={t("kbdInteractive.retry")} testId="kbd-interactive-round" />
          )}
          {roundKind === "step" && (
            <p className="kbd-interactive-prompt__step" data-testid="kbd-interactive-round">
              {tf("kbdInteractive.step", { n: String(current.round) })}
            </p>
          )}
          {(current.name || current.instructions) && (
            <ServerText name={current.name} instructions={current.instructions} />
          )}
          {waiting > 0 && (
            <PromptQueueLine
              text={waitingPromptsText(waiting, [])}
              testId="kbd-interactive-queue"
            />
          )}
          <div className="kbd-interactive-prompt__fields" data-testid="kbd-interactive-fields">
            {current.prompts.map((p, i) => {
              const label = promptLabel(p.prompt, i);
              const key = `${current.prompt_id}-${i}`;
              const common = {
                value: answers[i] ?? "",
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => setAnswer(i, e.target.value),
                onKeyDown: (e: React.KeyboardEvent) => handleKeyDown(i, e),
                autoFocus: i === 0,
                "data-testid": `kbd-interactive-input-${i}`,
              };
              // The label's own hook, so a test reads the prompt text of a
              // masked field too (labelled by its <label>, not aria-label).
              const labelTestId = `kbd-interactive-label-${i}`;
              return p.echo ? (
                <Field key={key} label={label} labelTestId={labelTestId}>
                  <Input {...common} aria-label={label} autoComplete="off" />
                </Field>
              ) : (
                <SecretField key={key} label={label} labelTestId={labelTestId} {...common} />
              );
            })}
          </div>
        </div>
      )}
    </Modal>
  );
}
