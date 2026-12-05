### Fixed

- Connection editor: a single jump host now sits in its own "Jump host" card,
  and every jump-host field is labelled with its hop ("Jump host password",
  "Hop 2 password"), so you can tell it apart from the target's fields after
  scrolling. The connection path now comes first, the explanation is in plain
  words (the OpenSSH `-J` / ProxyJump detail is in a tooltip) and "Add another
  hop" follows it (#6477).
