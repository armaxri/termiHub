import { useEffect, useState, useCallback } from "react";
import { Copy } from "lucide-react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { Button, TrustPrompt, toast, type TrustFact } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { onSshHostKeyPrompt, onSshHostKeyPromptClosed } from "@/services/events";
import { sshHostKeyDecision } from "@/services/api";
import type { SshHostKeyPromptPayload } from "@/types/sshHostKey";
import { useAppStore } from "@/store/appStore";
import { collectLiveTabs } from "@/store/layoutHelpers";
import { promptConnectionName } from "@/utils/promptOwner";
import {
  hostKeyChanges,
  knownHostsHoldsOldKey,
  knownHostsRemoveCommand,
} from "@/utils/hostKeyChanges";
import { hostKeyRoleText } from "@/utils/hostKeyRole";
import { KnownHostsRemoveConfirm } from "./KnownHostsRemoveConfirm";
import { t } from "@/i18n/catalog";
import type { HostKeySource } from "@/types/generated/HostKeySource";
import "./SshHostKeyPrompt.css";

/**
 * Label for a previously-trusted key, naming where it is recorded (#7755) so a
 * key termiHub remembers but `~/.ssh/known_hosts` replaced reads clearly.
 */
function priorKeyLabel(source: HostKeySource | undefined): string {
  if (source === "termihub") return "Remembered in termiHub";
  if (source === "knownHosts") return "In known_hosts";
  return "Previously trusted";
}

/**
 * What "Remember in termiHub" will not do, and the fix (#7819, #7860): the old
 * key stays in `~/.ssh/known_hosts`, so termiHub asks again until it is
 * removed. "Remove old key…" opens a confirmation that removes it (#7819), or
 * the user runs the copyable `ssh-keygen -R`. Pinned above the verdicts so it
 * is in view without scrolling, even at 800x600.
 */
function KnownHostsNote({ command, onRemove }: { command: string; onRemove: () => void }) {
  const noun = t("sshHostKey.knownHosts.copyNoun");
  const copy = () =>
    writeClipboard(command)
      .then(() => {
        // toast-policy: no-in-place-surface — the command is on the clipboard
        toast.success(`Copied ${noun} to clipboard`);
      })
      .catch((err: unknown) => {
        toast.failure({ title: `Couldn't copy ${noun}`, reason: err });
      });
  return (
    <span className="ssh-hostkey-command">
      <span>{t("sshHostKey.knownHosts.consequence")}</span>
      <span className="ssh-hostkey-command__row">
        <code className="ssh-hostkey-command__code" data-testid="ssh-hostkey-known-hosts-command">
          {command}
        </code>
        <Button
          iconOnly
          size="xs"
          variant="ghost"
          aria-label={`Copy ${noun}`}
          data-testid="ssh-hostkey-known-hosts-command-copy"
          icon={<Copy size={ICON_SIZE.xs} aria-hidden="true" />}
          onClick={() => void copy()}
        />
      </span>
      <Button
        size="xs"
        variant="secondary"
        className="ssh-hostkey-command__remove"
        data-testid="ssh-hostkey-known-hosts-remove"
        onClick={onRemove}
      >
        {t("sshHostKey.knownHosts.removeButton")}
      </Button>
    </span>
  );
}

/**
 * Global interactive SSH host-key trust dialog (#1959) — the terminal analogue
 * of the RDP {@link RemoteDesktopCertPrompt}.
 *
 * The SSH handshake blocks when a server presents an untrusted host key and
 * emits `ssh-host-key-prompt`; this dialog surfaces the SHA-256 fingerprint and
 * lets the user accept it once, accept and remember it for the host, or reject.
 * When the key *changed* for a previously-trusted host (`changed`), it warns
 * prominently about a possible man-in-the-middle, shows the previously-trusted
 * key(s) above the newly presented one (each with its key type, when known) so
 * the user can compare exactly what changed (#5627), and offers to
 * "Replace trusted key". The verdict is routed back to the blocked handshake
 * via `sshHostKeyDecision`.
 *
 * Any SSH connect path (terminal, tunnel, SFTP, jump host) can raise a prompt,
 * so this mounts once at the app root and serialises concurrent prompts through
 * a small queue — one dialog at a time.
 *
 * When the connect behind a prompt is aborted or times out, the backend sends
 * `ssh-host-key-prompt-closed` and the prompt is dropped from the queue — open
 * or still waiting — so nobody is asked to trust a key for a connect that no
 * longer exists (#5185).
 *
 * The prompt names its connect (`owner`); while it is open, that tab's
 * client-side connect deadline is paused, and it resumes once the prompt is
 * decided or closed (#5243). The owning tab also names the connection the
 * user clicked, shown above the host (#5862). A prompt with no owning
 * tab (tunnel, SFTP browser, agent, Test) shows the connection name the
 * backend connect put on the event instead (#5943).
 *
 * On a changed key the old and the new fingerprint are grouped in aligned
 * four-character pieces, each with a block glyph drawn from it, and the dialog
 * says in words what changed (#5862). First contact shows the glyph
 * too (#6699). Every fingerprint is shown in full, wrapped, never cut.
 *
 * A host that `~/.ssh/known_hosts` records only under other key types
 * (`other_key_type`, #7768) gets the same changed-key dialog and warning, but
 * says, as OpenSSH does, that keys of a different type are already known,
 * naming the recorded type(s) and the presented one.
 *
 * A host that a `known_hosts` `@cert-authority` line covers (`cert_authority`,
 * #7769) gets a neutral note: its administrator uses SSH host certificates,
 * which termiHub does not check yet, so the user compares the fingerprint.
 *
 * When the old key comes from `~/.ssh/known_hosts` (#7819), "Replace trusted
 * key" would be a false promise: termiHub checks known_hosts first, so the
 * prompt returns on every connect while the old entry is there. The button
 * then reads "Remember in termiHub". A note pinned above the buttons says
 * termiHub will ask again until that entry is removed and shows a copyable
 * `ssh-keygen -R` for the host, in view without scrolling at any size (#7860).
 * Its "Remove old key…" opens {@link KnownHostsRemoveConfirm}, which names the
 * host, the old and the new key and the file; once the old entry is removed,
 * the new key is trusted as "Replace trusted key" would (#7819).
 *
 * On a jump-host connect the backend says where the host sits on the path
 * (`role`, #6968); a "Via" row then reads "Jump host 1 of 2", so a bastion that
 * is not the connection's own host is explained rather than alarming.
 */
export function SshHostKeyPrompt() {
  const [queue, setQueue] = useState<SshHostKeyPromptPayload[]>([]);
  const current = queue[0] ?? null;
  // The known_hosts removal confirmation, for the prompt with this id (#7819).
  const [removeFor, setRemoveFor] = useState<string | null>(null);
  // The connection behind the prompt: the terminal tab that raised it first
  // (#5862), else the name the backend connect gave it — a tunnel, SFTP
  // browser, agent or Test has no tab (#5943). A string selector, so the
  // dialog only re-renders when it changes.
  const tabConnectionName = useAppStore((s) =>
    promptConnectionName(current?.owner, collectLiveTabs(s))
  );
  const connectionName = tabConnectionName ?? (current?.connection_name?.trim() || undefined);

  useEffect(() => {
    const unlisteners: (() => void)[] = [];
    let active = true;
    const keep = (fn: () => void) => {
      if (active) unlisteners.push(fn);
      else fn();
    };
    void onSshHostKeyPrompt((payload) => {
      // The owning tab's connect deadline waits while the user decides (#5243).
      useAppStore.getState().pauseConnectDeadlineForPrompt(payload.prompt_id, payload.owner);
      setQueue((q) => [...q, payload]);
    }).then(keep);
    void onSshHostKeyPromptClosed(({ prompt_id }) => {
      useAppStore.getState().resumeConnectDeadlineForPrompt(prompt_id);
      setQueue((q) => q.filter((p) => p.prompt_id !== prompt_id));
    }).then(keep);
    return () => {
      active = false;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  const decide = useCallback(
    (accept: boolean, remember: boolean) => {
      if (!current) return;
      // Decided: the connect's own deadline runs again (#5243).
      useAppStore.getState().resumeConnectDeadlineForPrompt(current.prompt_id);
      void sshHostKeyDecision(current.prompt_id, accept, remember);
      setQueue((q) => q.slice(1));
    },
    [current]
  );

  const changed = current?.changed ?? false;

  // On a changed key, the backend sends the key(s) trusted before — from
  // termiHub's own store and/or ~/.ssh/known_hosts — so the user can compare
  // old vs new (#5627). Absent on first contact.
  const priorKeys = current?.previous_keys ?? [];
  const hasPrior = priorKeys.length > 0;
  const hostPort = current ? `${current.host}:${current.port}` : "";
  const via = hostKeyRoleText(current?.role);
  // The old key is in ~/.ssh/known_hosts, which termiHub reads first:
  // remembering the new key here does not stop the prompt (#7819).
  const staleKnownHosts = current ? knownHostsHoldsOldKey(current) : false;

  const facts: TrustFact[] = current
    ? [
        ...(connectionName
          ? [{ label: "Connection", value: connectionName, testId: "ssh-hostkey-connection" }]
          : []),
        ...(via ? [{ label: "Via", value: via, testId: "ssh-hostkey-role" }] : []),
        { label: "Host", value: hostPort, testId: "ssh-hostkey-host" },
        // With a prior to compare against, each fingerprint carries its own key
        // type: the previously trusted key(s) first, then the presented one.
        ...(hasPrior
          ? []
          : [{ label: "Key type", value: current.key_type, testId: "ssh-hostkey-type" }]),
        ...priorKeys.map((key, i): TrustFact => {
          const testId = `ssh-hostkey-prev-fingerprint${i === 0 ? "" : `-${i}`}`;
          return {
            label: priorKeyLabel(key.source),
            value: key.fingerprint,
            detail: key.key_type ?? undefined,
            detailTestId: `${testId}-type`,
            mono: true,
            copyable: true,
            copyNoun: "previously trusted fingerprint",
            glyph: true,
            glyphTestId: `${testId}-glyph`,
            testId,
            copyTestId: `${testId}-copy`,
          };
        }),
        {
          label: hasPrior ? "Now presented" : "Fingerprint",
          value: current.fingerprint,
          ...(hasPrior
            ? {
                detail: current.key_type,
                detailTestId: "ssh-hostkey-type",
                copyNoun: "new fingerprint",
              }
            : {}),
          // The block glyph on first contact too (#6699), so the key looks the
          // same the next time it is shown — and different if it changed.
          glyph: true,
          glyphTestId: "ssh-hostkey-fingerprint-glyph",
          mono: true,
          copyable: true,
          testId: "ssh-hostkey-fingerprint",
          copyTestId: "ssh-hostkey-fingerprint-copy",
        },
      ]
    : [];

  return (
    <>
      <TrustPrompt
        open={current !== null}
        changed={changed}
        unknownTitle="Unknown host key"
        changedTitle="Host key changed"
        unknownLead="The SSH server presented a host key that is not yet trusted for:"
        changedLead={
          current?.other_key_type
            ? t("sshHostKey.otherType.lead")
            : "The SSH server presented a different host key than the one you trusted for:"
        }
        changedWarningSubject="host key for this server"
        facts={facts}
        changes={current ? hostKeyChanges(current) : []}
        changesTestId="ssh-hostkey-changes"
        notice={current?.cert_authority ? t("sshHostKey.certAuthority.notice") : undefined}
        noticeDetail={current?.cert_authority ? t("sshHostKey.certAuthority.detail") : undefined}
        noticeTestId="ssh-hostkey-cert-authority"
        onReject={() => decide(false, false)}
        onAcceptOnce={() => decide(true, false)}
        onAcceptForHost={() => decide(true, true)}
        changedAcceptForHostLabel={
          staleKnownHosts ? t("sshHostKey.knownHosts.acceptForHost") : "Replace trusted key"
        }
        changedHint={
          staleKnownHosts ? (
            t("sshHostKey.knownHosts.hint")
          ) : (
            <>
              Verify the new fingerprint matches the one your server administrator reports.
              &ldquo;Replace trusted key&rdquo; replaces the old key for {hostPort}, so you are not
              asked again.
            </>
          )
        }
        changedDecisionNote={
          staleKnownHosts && current ? (
            <KnownHostsNote
              command={knownHostsRemoveCommand(current.host, current.port)}
              onRemove={() => setRemoveFor(current.prompt_id)}
            />
          ) : undefined
        }
        decisionNoteTestId="ssh-hostkey-known-hosts-note"
        modalTestId="ssh-hostkey-prompt"
        rejectTestId="ssh-hostkey-reject"
        acceptOnceTestId="ssh-hostkey-accept-once"
        acceptForHostTestId="ssh-hostkey-accept-remember"
        warningTestId="ssh-hostkey-mitm-warning"
      />
      {current && (
        <KnownHostsRemoveConfirm
          open={removeFor === current.prompt_id}
          host={current.host}
          port={current.port}
          newKeyType={current.key_type}
          newFingerprint={current.fingerprint}
          onCancel={() => setRemoveFor(null)}
          onRemoved={() => {
            setRemoveFor(null);
            // The old entry is gone: trust the new key, as "Replace trusted key".
            decide(true, true);
          }}
        />
      )}
    </>
  );
}
