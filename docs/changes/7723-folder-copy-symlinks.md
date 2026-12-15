### Security

- File transfers: uploading, downloading or copying a folder no longer follows symbolic links to
  folders. Before, a link such as `home -> ~` inside the folder uploaded the whole home folder
  (including `~/.ssh`), and a link loop such as `loop -> .` never ended. An upload now recreates
  the link on a server that supports links; otherwise the link is skipped and listed in the
  transfer summary, and a move keeps its source (#7723).
