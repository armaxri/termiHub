/**
 * What a failure's reason means for Retry (#6522): a cause that will not go
 * away by itself — no permission, no free space, a missing path — gets a hint
 * so the user does not retry in vain. A transient cause (a dropped connection,
 * a timeout) gets none: Retry may well help.
 *
 * Shared by every surface that offers Retry on a file operation: a failed
 * transfer's row and a file that did not load or save.
 */
export function permanentFailureHint(error: string): string | null {
  const text = error.toLowerCase();
  if (/permission denied|access (is )?denied|not permitted|eacces|eperm/.test(text)) {
    return "Retry won't help until the permissions allow it.";
  }
  if (/no space|disk full|quota exceeded|enospc|edquot/.test(text)) {
    return "Retry won't help until there is free space.";
  }
  if (/no such file|not found|does not exist|enoent/.test(text)) {
    return "Retry won't help until the path exists.";
  }
  return null;
}
