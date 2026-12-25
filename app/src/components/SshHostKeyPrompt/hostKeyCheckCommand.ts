/**
 * The OpenSSH host-key file stem for a key algorithm (#8844): the `<type>` of
 * `/etc/ssh/ssh_host_<type>_key.pub`. `null` when the algorithm has no
 * standard host-key file, e.g. a security-key type.
 */
export function hostKeyFileType(keyType: string): string | null {
  const algorithm = keyType
    .trim()
    .toLowerCase()
    .replace(/-cert-v\d+@openssh\.com$/, "");
  if (algorithm === "ssh-ed25519" || algorithm === "ed25519") return "ed25519";
  if (algorithm === "ssh-rsa" || algorithm.startsWith("rsa-sha2-") || algorithm === "rsa")
    return "rsa";
  if (algorithm.startsWith("ecdsa-sha2-") || algorithm === "ecdsa") return "ecdsa";
  if (algorithm === "ssh-dss" || algorithm === "dsa") return "dsa";
  return null;
}

/**
 * The command that prints the server's own fingerprint of its host key
 * (#8844), run on the server: `ssh-keygen -lf /etc/ssh/ssh_host_<type>_key.pub`
 * for the presented key type. For a type with no standard file it prints every
 * host key the server has, so the user picks the matching line.
 */
export function hostKeyCheckCommand(keyType: string): string {
  const type = hostKeyFileType(keyType);
  return type
    ? `ssh-keygen -lf /etc/ssh/ssh_host_${type}_key.pub`
    : 'for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done';
}
