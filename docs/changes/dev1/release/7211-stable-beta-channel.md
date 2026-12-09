### Changed

- termiHub releases are published as normal GitHub releases, titled "Public
  Beta" for v0.x, instead of GitHub pre-releases. The update check, **Download
  and install** and the agent's self-update read GitHub's latest release, which
  never points at a pre-release, so they now find each new version instead of
  reporting "Check failed" (#7211).
