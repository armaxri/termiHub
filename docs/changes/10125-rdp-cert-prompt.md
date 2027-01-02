### Fixed

- Remote Desktop: a changed RDP server certificate now offers "Replace trusted
  certificate" with a hint that says it replaces the old certificate, and lists
  what changed, like the SSH host-key prompt. Both the first-contact and the
  changed-certificate prompt have a "How do I check?" section with a PowerShell
  line to run on the RDP host. It prints the certificate's fingerprint in the
  same `sha256:AA:BB:…` format as the prompt (#10125).
