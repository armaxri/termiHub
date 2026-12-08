/**
 * Hosts the `builtinTypes` scenario's `test_connection` answers by (#6648). A
 * plain module so both the browser mock and the Node spec can import it.
 */
export const TEST_HOSTS = {
  /** The test is refused, as a closed port refuses it. */
  refused: "unreachable.example",
  /** The test hangs until it is cancelled. */
  held: "slow.example",
} as const;
