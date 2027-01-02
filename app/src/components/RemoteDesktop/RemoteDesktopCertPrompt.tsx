import { TrustPrompt, type TrustFact } from "@/components/ui";
import type { RemoteDesktopCertPromptPayload } from "@/types/remoteDesktop";
import { certificateChanges } from "@/utils/hostKeyChanges";
import { RdpCertCheckHelp } from "./RdpCertCheckHelp";

interface RemoteDesktopCertPromptProps {
  /** The pending prompt, or `null` when no decision is needed. */
  prompt: RemoteDesktopCertPromptPayload | null;
  /**
   * The name of the connection being opened or tested, shown above the host
   * (#5862). Omitted when there is none to name.
   */
  connectionName?: string;
  /** Called with the user's verdict: `accept` proceeds, `remember` persists it. */
  onDecision: (accept: boolean, remember: boolean) => void;
}

const UNKNOWN_LEAD = "The RDP server presented a certificate that is not yet trusted for:";
const CHANGED_LEAD =
  "The RDP server presented a different certificate than the one you trusted for:";

/**
 * The lead sentences of a prompt for a server the session was redirected to
 * (#8475): they name the server that sent the session on and the target, so
 * the user is not asked to trust a host they never typed without knowing why.
 * A later redirection also says which one it is.
 */
export function redirectLeads(
  from: string,
  target: string,
  hop: number | undefined
): { unknown: string; changed: string } {
  const sentOn = `${from} sent you on to ${target}.`;
  const which = hop !== undefined && hop > 1 ? ` This is redirect ${hop} of this session.` : "";
  return {
    unknown: `${sentOn}${which} Its certificate is not yet trusted:`,
    changed: `${sentOn}${which} It presented a different certificate than the one you trusted for:`,
  };
}

/**
 * Interactive server-certificate trust dialog for RDP (#1767) — the SSH
 * host-key-prompt analogue for remote desktops.
 *
 * The RDP host presented an untrusted certificate; the user eyeballs the
 * SHA-256 public-key fingerprint and chooses to accept it once, accept and
 * remember it for this host, or reject the connection. When the fingerprint
 * *changed* for a previously-trusted host (`changed`), the dialog warns
 * prominently about a possible man-in-the-middle before offering to proceed.
 *
 * Rendered through the shared {@link TrustPrompt} primitive, so the
 * MITM warning and three-verdict footer stay identical to the SSH host-key
 * prompt, and names the connection the user opened (#5862). When the host is
 * a server the session was redirected to, the lead says which server sent it
 * there (#8475); the verdicts stay the same. The verdict is routed back to the
 * backend via `remoteDesktopCertDecision`.
 *
 * It carries the SSH prompt's safety aids through the same shared pieces
 * (#10125): a changed certificate offers "Replace trusted certificate" with a
 * hint that says it replaces the old one, and lists what changed
 * ({@link certificateChanges}); first contact and a change alike have "How do I
 * check?" ({@link RdpCertCheckHelp}) with a PowerShell line that prints the
 * server's fingerprint in this prompt's format. The Host is the name the RDP
 * trust store keys on, as Settings ▸ Trusted hosts lists it: that store trusts
 * a certificate per host, not per port, so no port is shown.
 */
export function RemoteDesktopCertPrompt({
  prompt,
  connectionName,
  onDecision,
}: RemoteDesktopCertPromptProps) {
  // On a changed certificate the backend sends the fingerprint(s) its RDP trust
  // store remembered for this host, so the user can compare old vs new (#6792),
  // as the SSH host-key prompt does. Absent on first contact: never invented.
  const priorFingerprints = prompt?.changed ? (prompt.previous_fingerprints ?? []) : [];
  const hasPrior = priorFingerprints.length > 0;
  const redirectedFrom = prompt?.redirected_from?.trim() || undefined;
  const leads = redirectedFrom
    ? redirectLeads(redirectedFrom, prompt?.host ?? "", prompt?.redirect_hop)
    : { unknown: UNKNOWN_LEAD, changed: CHANGED_LEAD };

  const facts: TrustFact[] = prompt
    ? [
        ...(connectionName?.trim()
          ? [{ label: "Connection", value: connectionName.trim(), testId: "cert-connection" }]
          : []),
        { label: "Host", value: prompt.host, testId: "cert-host" },
        ...(redirectedFrom
          ? [{ label: "Sent on by", value: redirectedFrom, testId: "cert-redirected-from" }]
          : []),
        ...(prompt.subject
          ? [{ label: "Subject", value: prompt.subject, testId: "cert-subject" }]
          : []),
        ...(prompt.issuer
          ? [{ label: "Issuer", value: prompt.issuer, testId: "cert-issuer" }]
          : []),
        ...priorFingerprints.map((fingerprint, i): TrustFact => {
          const testId = `cert-prev-fingerprint${i === 0 ? "" : `-${i}`}`;
          return {
            label: "Previously trusted",
            value: fingerprint,
            mono: true,
            copyNoun: "previously trusted fingerprint",
            glyphTestId: `${testId}-glyph`,
            testId,
            copyTestId: `${testId}-copy`,
          };
        }),
        {
          label: hasPrior ? "Now presented" : "Fingerprint",
          value: prompt.fingerprint,
          ...(hasPrior ? { copyNoun: "new fingerprint" } : {}),
          mono: true,
          // The same block glyph as the SSH host-key prompt (#6699).
          glyphTestId: "cert-fingerprint-glyph",
          testId: "cert-fingerprint",
          copyTestId: "cert-fingerprint-copy",
        },
      ]
    : [];

  return (
    <TrustPrompt
      open={prompt !== null}
      changed={prompt?.changed ?? false}
      unknownTitle="Untrusted certificate"
      changedTitle="Certificate changed"
      unknownLead={leads.unknown}
      changedLead={leads.changed}
      changedWarningSubject="certificate for this host"
      facts={facts}
      identityNoun="certificate"
      identityHost={prompt?.host}
      changes={prompt ? certificateChanges(prompt) : []}
      changesTestId="cert-changes"
      verifyHelp={prompt ? <RdpCertCheckHelp /> : undefined}
      onReject={() => onDecision(false, false)}
      onAcceptOnce={() => onDecision(true, false)}
      onAcceptForHost={() => onDecision(true, true)}
      modalTestId="remote-desktop-cert-prompt"
      rejectTestId="cert-reject"
      acceptOnceTestId="cert-accept-once"
      acceptForHostTestId="cert-accept-remember"
      warningTestId="cert-mitm-warning"
    />
  );
}
