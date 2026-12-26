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

/**
 * Serial ports the `builtinTypes` scenario's `test_connection` fails by
 * (#9107), with the backend's typed codes: one another program holds open
 * (`busy`) and one the OS will not open for this user (`permission_denied`).
 */
export const TEST_SERIAL_PORTS = {
  /** Another program has the port open. */
  busy: "/dev/ttyUSB1",
  /** The OS refuses to open the port for this user. */
  denied: "/dev/ttyS-denied",
} as const;
