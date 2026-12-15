/**
 * Where a path or URL shown in the agent setup wizard is cut (#6721): its
 * last segment, the file it names, stays whole, and the directories before
 * it lose their middle. `undefined` when there is no directory to cut.
 */
export function pathTailStart(text: string): number | undefined {
  const at = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
  return at > 0 && at < text.length - 1 ? at : undefined;
}
