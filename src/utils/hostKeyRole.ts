import type { SshHostKeyRole } from "@/types/generated/SshHostKeyRole";

/**
 * Where the host of an SSH host-key prompt sits on a jump-host path, in words
 * for the dialog's "Via" row (#6968): "Jump host 1 of 2" for a hop, "2 jump
 * hosts" for the target reached through them. A bastion that is not the
 * connection's own host is then explained rather than alarming. `undefined`
 * for a direct connect (no role).
 */
export function hostKeyRoleText(role: SshHostKeyRole | null | undefined): string | undefined {
  if (!role) return undefined;
  if (role.kind === "jumpHost") return `Jump host ${role.index} of ${role.count}`;
  return role.hops === 1 ? "1 jump host" : `${role.hops} jump hosts`;
}
