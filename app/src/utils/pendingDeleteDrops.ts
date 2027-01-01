/**
 * How to drop each deferred delete (`deferDelete`) still inside its undo
 * window. Kept apart from `undoableDelete.ts`, with no imports, so the test
 * setup can drop them without loading the UI ahead of a test's mocks.
 */
export const pendingDrops = new Map<() => Promise<void>, () => void>();

/**
 * Drop every deferred delete still inside its undo window, without committing
 * or rejecting it: test teardown, so a delete one test started cannot commit
 * into the next test's store when its real-time window ends there. Its promise
 * never settles.
 */
export function dropPendingDeletes(): void {
  for (const drop of [...pendingDrops.values()]) drop();
}
