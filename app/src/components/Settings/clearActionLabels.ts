/**
 * One label per clear/forget action (#8405). Settings ▸ Sessions and Settings ▸
 * Stored data offer the same clears, and Trusted hosts and Stored data the same
 * forgets; both pages take the label from here, so the same action reads the
 * same wherever it is offered.
 */
export const CLEAR_ACTION_LABELS = {
  sessionHistory: "Clear session history",
  networkToolHistory: "Clear network tool history",
  sshHostKeys: "Forget all host keys",
  rdpCertificates: "Forget all certificates",
  forgetHost: "Forget host",
  importedConfirmations: "Revoke all confirmations",
  savedPasswords: "Delete all saved passwords",
  skippedUpdate: "Clear skipped update",
} as const;
