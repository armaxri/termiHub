/**
 * The PowerShell line that prints an RDP server's own certificate fingerprint
 * (#10125), run on the Windows host as administrator, in the exact format the
 * certificate prompt shows: `sha256:` and the SHA-256 digest as upper-case hex
 * bytes joined by colons.
 *
 * It finds the certificate the RDP listener (`RDP-Tcp`) actually uses, by the
 * thumbprint in `Win32_TSGeneralSetting.SSLCertificateSHA1Hash`, in the local
 * machine's "Remote Desktop" store (the self-signed default) or "My" (a
 * certificate an administrator or policy set). The prompt's fingerprint is the
 * SHA-256 of the certificate's public key (the `subjectPublicKey` bits, which
 * `GetPublicKey()` returns), not of the whole certificate, so
 * `GetCertHash('SHA256')` and the SHA-1 thumbprint Windows shows would never
 * match it. Works in Windows PowerShell 5.1 and PowerShell 7.
 */
export const RDP_CERT_CHECK_COMMAND =
  "$h = (Get-CimInstance -Namespace root/cimv2/TerminalServices -ClassName Win32_TSGeneralSetting " +
  "-Filter \"TerminalName='RDP-Tcp'\").SSLCertificateSHA1Hash; " +
  "$c = Get-ChildItem 'Cert:\\LocalMachine\\Remote Desktop', 'Cert:\\LocalMachine\\My' | " +
  "Where-Object Thumbprint -eq $h | Select-Object -First 1; " +
  "'sha256:' + (([Security.Cryptography.SHA256]::Create().ComputeHash($c.GetPublicKey()) | " +
  "ForEach-Object { $_.ToString('X2') }) -join ':')";
