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
 * its error code, say) whose text may not say so.
 */
export function permanentFailureHint(
  error: string,
  { permission = false }: { permission?: boolean } = {}
): string | null {
  const text = error.toLowerCase();
  if (
    permission ||
    /permission denied|access (is )?denied|not permitted|eacces|eperm|don't have permission/.test(
      text
    )
  ) {
    return "Retry won't help until the permissions allow it.";
  }
  if (/no space|disk full|quota exceeded|enospc|edquot/.test(text)) {
    return "Retry won't help until there is free space.";
  }
  if (/no such file|not found|does not exist|no longer exists|enoent/.test(text)) {
    return "Retry won't help until the path exists.";
  }
  return null;
}
