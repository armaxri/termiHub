/**
 * The words Set up agent uses for the system an agent runs on (#9973). The
 * system line, the architecture warning and Details all name it the same way,
 * whether the build is known or no agent is built for the host.
 */

/** A detected host as "<OS> on <processor>", e.g. "Linux on riscv64". */
export function hostSystem(os: string, arch: string): string {
  return `${os} on ${arch}`;
}

/** The system line above the source choice, e.g. "For Linux on riscv64". */
export function agentSystemLine(system: string): string {
  return `For ${system}`;
}
