### Fixed

- SSH host keys: a connection refused because its host key is marked
  `@revoked` in `known_hosts` no longer reads as "You rejected the host key"
  with a Review key button that could never work. Terminal tabs, file-browser
  tabs, the Services list and agent rows now say the key has been revoked,
  explain what to do, and offer Edit connection instead of Review key or Retry
  (#7818).
