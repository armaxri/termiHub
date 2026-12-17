### Changed

- Agent update on Linux: when an update cannot remove the root `termihub-agent` service of an
  earlier setup (no passwordless `sudo`), termiHub now says so after the update, with the
  command that removes it as root. Before, only the log said so (#7774).
