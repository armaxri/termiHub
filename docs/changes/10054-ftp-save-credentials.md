### Fixed

- The FTP connection editor now has the same **Save credentials** switch as SSH.
  With it on, the password goes to your saved passwords and the next connect
  does not ask; with it off, the editor says passwords aren't saved. Before,
  a typed FTP password was dropped on Save without a word (#10054).
- The plain-FTP cleartext warning in the FTP editor appears once, and no
  longer shows after you choose explicit or implicit FTPS (#10054).
