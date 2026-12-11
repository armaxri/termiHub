### Fixed

- Replacing a file inside a Docker container and then cancelling the upload no
  longer destroys the original. The upload now writes a hidden partial next to
  the file and swaps it in only once every byte has arrived, keeping the
  original's permissions. The same holds for a copy onto a container from
  another session.
- Where the container cannot swap the file in one step (a read-only folder, a
  symlinked or hard-linked file), the upload still writes in place, and the
  Cancel button warns that the file may be left partly written. Cancelling
  never deletes a file that was already there.
