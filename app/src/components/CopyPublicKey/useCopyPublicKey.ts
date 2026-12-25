import { useEffect, useState } from "react";
import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { readSshPublicKey } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { t } from "@/i18n/catalog";

/**
 * Where the public key comes from: the private key file on this computer
 * (read through `read_ssh_public_key`), or the public key text already in
 * hand (a key just generated).
 */
export type PublicKeySource = { keyPath: string } | { publicKey: string };

/** The result of the last copy, shown in place beside the button. */
export interface CopyPublicKeyStatus {
  ok: boolean;
  /** The one success or failure wording (#8650). */
  message: string;
  /** Why it failed, as the backend or clipboard said it. */
  detail?: string;
}

/** What {@link useCopyPublicKey} returns. */
export interface CopyPublicKey {
  /** Read the public key (when given a path) and put it on the clipboard. */
  copy: () => Promise<void>;
  /** The last copy's result, `null` before the first copy or after a reset. */
  status: CopyPublicKeyStatus | null;
  /** Forget the last result (a dialog opening afresh). */
  reset: () => void;
  /** Whether there is a key to copy at all (a blank path has none). */
  canCopy: boolean;
}

/** The text a source names, for resetting the status when it changes. */
function sourceKey(source: PublicKeySource): string {
  return "keyPath" in source ? `path:${source.keyPath}` : `key:${source.publicKey}`;
}

/** The public key of `source`, read from its file when it is a path. */
async function publicKeyOf(source: PublicKeySource): Promise<string> {
  return "keyPath" in source ? readSshPublicKey(source.keyPath) : source.publicKey;
}

/**
 * The one "Copy public key" (#8650). The connection editor's key actions, the
 * Generate and Install dialogs and a rejected key sign-in all copy through it,
 * so they say the same on success and on failure. A result belongs to the key
 * it was read from: it clears when the source changes.
 */
export function useCopyPublicKey(source: PublicKeySource): CopyPublicKey {
  const [status, setStatus] = useState<CopyPublicKeyStatus | null>(null);
  const key = sourceKey(source);

  useEffect(() => setStatus(null), [key]);

  const copy = async () => {
    try {
      await writeClipboard(await publicKeyOf(source));
      setStatus({ ok: true, message: t("connection.publicKey.copied") });
    } catch (err) {
      setStatus({
        ok: false,
        message: t("connection.publicKey.copyFailed"),
        detail: errorMessage(err),
      });
    }
  };

  const canCopy = "keyPath" in source ? source.keyPath.trim() !== "" : source.publicKey !== "";

  return { copy, status, reset: () => setStatus(null), canCopy };
}
