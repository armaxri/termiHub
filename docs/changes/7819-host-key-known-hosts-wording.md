### Fixed

- SSH: when the old key of a changed host comes from `~/.ssh/known_hosts`, **Host key changed**
  no longer promises "you are not asked again" (#7819). termiHub checks `known_hosts` first and
  never writes it, so the dialog now says it will ask again until that entry is updated, its
  button reads **Remember in termiHub**, and it shows a copyable `ssh-keygen -R` command for the
  host (`[host]:port` for a port other than 22). For a host known under another key type, the
  dialog no longer says "Keys of a different type are already known" twice.
