### Fixed

- Remote file editor: Save no longer overwrites a change someone else made on
  the server. Every save checks the file first, and when it changed since you
  opened or last saved it, the editor shows the "changed on disk" notice
  instead of writing (#7097).
- Remote file editor: the toolbar now says when the connection is
  reconnecting, failed or ended. Save waits for it, your edits stay in the
  editor, and **Save a copy on this computer…** keeps them in a local file
  (#7097).
- Remote file editor: a failed save reads "Couldn't save <file>" with the
  reason and offers **Retry** and **Save a copy on this computer…**. A file
  that could not be opened offers **Retry** and **Close tab** (#7097).
