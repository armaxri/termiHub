/**
 * Hosts the `builtinTypes` scenario's `test_connection` answers by (#6648). A
 * plain module so both the browser mock and the Node spec can import it.
 */
export const TEST_HOSTS = {
  /** The test is refused, as a closed port refuses it. */
  refused: "unreachable.example",
  /** The test hangs until it is cancelled. */
  held: "slow.example",
  /** The server rejects the sign-in: a wrong password (#10057). */
  authFailed: "wrong-password.example",
  /** The unknown host key was rejected in the trust prompt (#10057). */
  hostKeyRejected: "new-key.example",
  /** The name does not resolve (#10057). */
  notFound: "no-such-host.example",
  /** A jump host with this address rejects the sign-in (#10057, #8889). */
  hopRejects: "bastion-rejects.example",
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
