### Fixed

- Typing or pasting `user@host:port` or `ssh://user@host` into a connection's Host field, or into
  a jump host's Host field, now fills Host, Port and Username when you leave the field (#9357). It
  used to leave `user@` or the scheme in Host, so Test failed with "Host not found". Username is
  filled only when it is empty; if it already names another user, that user is kept and the field
  says so. Quick connect now also accepts `ssh://` and refuses other schemes such as `rdp://`.
