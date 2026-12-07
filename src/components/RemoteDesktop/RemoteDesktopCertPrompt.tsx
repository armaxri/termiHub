import { TrustPrompt, type TrustFact } from "@/components/ui";
import type { RemoteDesktopCertPromptPayload } from "@/types/remoteDesktop";

interface RemoteDesktopCertPromptProps {
  /** The pending prompt, or `null` when no decision is needed. */
  prompt: RemoteDesktopCertPromptPayload | null;
  /**
   * The name of the connection being opened or tested, shown above the host
   * (#5862, R-111). Omitted when there is none to name.
   */
  connectionName?: string;
  /** Called with the user's verdict: `accept` proceeds, `remember` persists it. */
  onDecision: (accept: boolean, remember: boolean) => void;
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
 * Rendered through the shared {@link TrustPrompt} primitive (UISF-007), so the
 * MITM warning and three-verdict footer stay identical to the SSH host-key
 * prompt, and names the connection the user opened (#5862). The verdict is
 * routed back to the backend via `remoteDesktopCertDecision`.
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

  const facts: TrustFact[] = prompt
    ? [
        ...(connectionName?.trim()
          ? [{ label: "Connection", value: connectionName.trim(), testId: "cert-connection" }]
          : []),
        { label: "Host", value: prompt.host, testId: "cert-host" },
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
          value: prompt.fingerprint,
          ...(hasPrior ? { copyNoun: "new fingerprint" } : {}),
          mono: true,
          copyable: true,
          // The same block glyph as the SSH host-key prompt (#6699).
          glyph: true,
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
      unknownLead="The RDP server presented a certificate that is not yet trusted for:"
      changedLead="The RDP server presented a different certificate than the one you trusted for:"
      changedWarningSubject="certificate for this host"
      facts={facts}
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
