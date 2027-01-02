### Changed

- Settings ▸ Trusted hosts: the button on each remembered SSH host key and RDP
  certificate now says **Forget** instead of "Revoke". It only makes the next
  connect ask again; it never refuses a key, which is what "revoked" means
  elsewhere in termiHub. The SSH description says how to refuse a key
  (`@revoked` in `~/.ssh/known_hosts`) (#10126).
- Forgetting a key or a whole host now shows a toast with **Undo**, which puts
  the keys back with their key type or subject and the date they were trusted
  (#10126).
- Each remembered fingerprint has the same copy button as the trust prompt, so
  it can be sent to an administrator without retyping it (#10126).
