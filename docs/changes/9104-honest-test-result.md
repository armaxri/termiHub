### Fixed

- Connection editor: a successful Test now says exactly what it checked (#9104). RDP and VNC say
  "Signed in as builder on host:3389", like SSH. Telnet with auto-login says "Reached host:23 ·
  sign-in not checked", because the Test ends before the auto-login runs; RDP in TLS mode, which
  sends the credentials without CredSSP, says the same. A failed Test's "Go to Port" is an
  underlined link, the same as the "Still needed:" links.
