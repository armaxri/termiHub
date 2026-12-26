import type { FileOpFailureKind } from "./fileOpError";

/** The hint of each cause that will not go away by itself. */
const KIND_HINTS = {
  permission_denied: "Retry won't help until the permissions allow it.",
  disk_full: "Retry won't help until there is free space.",
  not_found: "Retry won't help until the path exists.",
} as const satisfies Partial<Record<FileOpFailureKind, string>>;

/** Whether `kind` is a cause with a {@link KIND_HINTS} entry. */
function isPermanentKind(kind: FileOpFailureKind): kind is keyof typeof KIND_HINTS {
  return kind in KIND_HINTS;
}

/**
 * What a failure's reason means for Retry (#6522): a cause that will not go
 * away by itself — no permission, no free space, a missing path — gets a hint
 * so the user does not retry in vain. A transient cause (a dropped connection,
 * a timeout) gets none: Retry may well help.
 *
 * Shared by every surface that offers Retry on a file operation: a failed
 * transfer's row and a file that did not load or save — the one source of
 * this wording.
 *
 * The file browser's own plain reasons ("you don't have permission", "it no
 * longer exists", from `fileOpError`) count too, so a worded failure whose
 * server text says nothing recognisable still gets its hint (#8804).
 *
 * `permission` marks a failure already known to be a permission refusal (from
 * its error code, say) whose text may not say so. `kind` is the failure's
 * typed cause (#9130): when it is known it decides, and the text is read only
 * for a failure that carries none.
 */
export function permanentFailureHint(
  error: string,
  { permission = false, kind }: { permission?: boolean; kind?: FileOpFailureKind } = {}
): string | null {
  if (kind && kind !== "other") return isPermanentKind(kind) ? KIND_HINTS[kind] : null;
  const text = error.toLowerCase();
  if (
    permission ||
    /permission denied|access (is )?denied|not permitted|eacces|eperm|don't have permission/.test(
      text
    )
  ) {
    return KIND_HINTS.permission_denied;
  }
  if (/no space|disk full|quota exceeded|enospc|edquot/.test(text)) {
    return KIND_HINTS.disk_full;
  }
  if (/no such file|not found|does not exist|no longer exists|enoent/.test(text)) {
    return KIND_HINTS.not_found;
  }
  return null;
}
