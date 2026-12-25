### Changed

- SSH: the **Unknown host key** prompt no longer shows a checked shield, which reads as
  "verified", on a key nobody has checked (#8844). It now shows a shield with a question mark, and
  so does the RDP **Untrusted certificate** prompt. A **How do I check?** disclosure under the
  fingerprint gives the command to run on the server for the presented key type, ready to copy
  (for example `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`), and says that the two
  `SHA256:` fingerprints must match exactly. **Host key changed** offers the same help for the
  new key.
