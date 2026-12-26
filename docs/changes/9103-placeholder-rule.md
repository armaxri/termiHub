### Changed

- Connection editor: placeholders no longer read as values (#9103). Example values now start with
  "e.g." ("e.g. server.example.com", "e.g. deploy" instead of "root"), fields with a default show
  it as "Default (45 s)" built from the real default, and fields where an empty value means
  something say so with "Blank: …" ("Blank: login shell", "Blank: home directory"). Every
  connection type and the remote agent editor follow the same rule, and the jump-host timeout
  shares the SSH timeout's placeholder.
