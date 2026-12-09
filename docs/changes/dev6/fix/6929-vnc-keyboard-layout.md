### Fixed

- VNC: keys now type what your keyboard layout shows, not the US character at
  that position. On a German keyboard Z and Y no longer swap, ö/ä/ü/ß arrive,
  AltGr and Option characters such as `@ { } [ ] \ |` work, and dead keys
  (`^`, `´`) compose as they do locally (#6929).
- RDP: the connection tells the server your keyboard layout, so a server that
  follows the client layout uses yours (#6929).
