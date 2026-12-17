### Fixed

- SFTP: opening a remote file in the editor, saving it, and copying a file
  within the same session no longer fail with "Timeout" over a slow link while
  data is still moving. They now fail only when nothing moves for 60 s, and
  folder listings still give up quickly on a server that stops answering
  (#8002).
