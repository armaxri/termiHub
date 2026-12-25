### Changed

- Settings ▸ Trusted hosts shows remembered SSH host keys and RDP certificates in one list design.
  Each fingerprint now has the same small block pattern that the trust dialog draws beside it, so
  you can recognise the key you accepted. The RDP list gains the host filter for long lists.
- The note under the SSH list now says how `~/.ssh/known_hosts` relates to it: those keys are
  trusted but not listed, removing a key here never edits that file, and the host-key dialog
  offers to replace a changed key there after you confirm.
