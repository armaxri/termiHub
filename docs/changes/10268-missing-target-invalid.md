### Fixed

- A connection whose saved WSL distribution or shell is no longer installed now marks that field
  invalid in red at once and says why under it, the same as any other field error. Before, the
  footer said "Fix: distribution" while the field looked fine, with only a grey hint, and with no
  distribution installed the saved name was not mentioned at all.
