### Fixed

- SSH: when the old key of a changed host comes from `~/.ssh/known_hosts`, **Host key changed**
  no longer promises "you are not asked again" without touching that file (#7819): it says the
  old key is in `known_hosts` and that **Replace trusted key…** asks before changing it. For a
  host known under another key type, the dialog no longer says "Keys of a different type are
  already known" twice.
