### Fixed

- Opening a remote file in VS Code no longer loses or overwrites work. When
  the upload fails, the edited copy is kept: the message says where it is and
  offers Retry and a button that opens its folder. Nothing is uploaded when
  the copy has no changes. When the file changed on the server since you
  opened it, termiHub writes nothing and asks before overwriting it. The upload
  replaces the file in one step, so a dropped connection leaves the server's
  file as it was (#7726).

### Security

- Copies of remote files opened in VS Code, and X server cookies, are no
  longer written to a folder in the shared temp directory that other users on
  the computer could read or replace. They go to a folder only you can open,
  and the files only you can read. A copy left open when termiHub quit is
  cleaned up at the next start, unless it holds changes the server does not
  have (#7726).
