### Fixed

- Transfers: while files transfer, a progress update now redraws only the
  row of the transfer that moved, not every row in the Transfers panel and
  the file-browser footer, so a long queue no longer makes the window stutter
  (#6587).
