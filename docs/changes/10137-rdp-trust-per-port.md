### Changed

- RDP certificates are now remembered per host and port, like SSH host keys:
  a server on the default port 3389 is keyed by its host name alone, any other
  port as `host:port`. A certificate trusted on one port no longer covers
  another port of the same host, which now asks again. The certificate dialog's
  **Host** and **Settings ▸ Trusted hosts** show the same key. Certificates you
  trusted before stay trusted on port 3389 (#10137).
