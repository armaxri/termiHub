### Fixed

- Connection editor: an RDP Test in Auto security mode no longer says "Signed in" when the server
  chose TLS (#9119). TLS skips CredSSP, so the credentials are not checked until the session
  starts; the Test now says "Reached host:3389 · sign-in not checked". The line follows the
  security the server negotiated, not the configured mode. NLA and TLS modes read as before.
