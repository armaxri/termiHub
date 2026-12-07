### Fixed

- SSH host-key and RDP certificate prompts: fingerprints are now always shown
  in full. Each one wraps onto as many lines as it needs in its own box, with
  the copy button outside it. Before, a changed host key's old and new
  fingerprint were cut off at the right edge in a way that looked complete.
  Reject now stands apart from the accept buttons, and the first-contact
  prompt and the RDP certificate prompt show the fingerprint's block glyph
  too (#6699).
